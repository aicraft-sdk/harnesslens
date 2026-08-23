# harnesslens backend

Live, multi-tenant scoring API + Postgres backend for harnesslens (item 1 of
[`ARCHITECTURE.md`](../ARCHITECTURE.md)'s "Future direction" list). A standalone NestJS + Postgres
+ TypeORM package that never modifies `src/`, `action/`, or `leaderboard/`. See
[`docs/plans/2026-08-13-live-hosted-backend-design.md`](../docs/plans/2026-08-13-live-hosted-backend-design.md)
and
[`docs/plans/2026-08-13-live-hosted-backend-plan.md`](../docs/plans/2026-08-13-live-hosted-backend-plan.md)
for the full design/RFC.

> **Hosting is not yet decided.** No cloud/hosting provider has been chosen or configured. This
> package only defines the application and its local/container packaging; deploying it to a real
> environment is an explicit, deferred fast-follow.

## Local dev

```bash
cd backend
docker compose up -d --wait
curl -sf http://localhost:3000/health/db   # {"status":"ok"}
docker compose down -v
```

`docker compose up` builds and runs three services from `docker-compose.yml`:

- `db` — `postgres:16-alpine`, healthchecked via `pg_isready`.
- `migrate` — one-shot; runs `npm run migration:run` against `db`, then exits.
- `api` — the NestJS app, built from `Dockerfile`'s `dev` stage (`npm run start:dev`, watch mode,
  `./src` bind-mounted), starts only after `migrate` exits successfully. Listens on `:3000`.

`docker-compose.yml`'s `api`/`migrate` services pin `build.target: dev` explicitly, so they always
build the watch-mode dev stage regardless of what other stages exist in `Dockerfile` (see
"Container image" below).

Environment variables (see `.env.example`):

| Variable | Purpose |
|---|---|
| `PORT` | HTTP port (default `3000`). |
| `DATABASE_URL` | Postgres connection string. Required — the app fails fast at startup if unset. |
| `SUBMIT_RATE_LIMIT_PER_MIN` | `POST /submissions` rate-limit threshold per IP per 60s window (default `30`). |

## Container image

`Dockerfile` is multi-stage, stages defined in this order:

1. `dev` — watch-mode dev container (`npm run start:dev`), used by `docker-compose.yml`.
2. `build` — `npm ci && npm run build`, produces `dist/`.
3. `runtime` — production-shaped: `npm ci --omit=dev`, copies `dist/` from `build`, runs as the
   image's built-in non-root `node` user, `CMD ["node", "dist/main.js"]`. No bind mounts, no dev
   dependencies.

> **Always pass `--target` explicitly.** A bare `docker build .` (no `--target`) silently resolves
> to the *last* stage defined in the Dockerfile — currently `runtime`, not `dev` — because Docker
> builds the final stage by default when none is named. `docker-compose.yml`'s `api`/`migrate`
> services already pin `build.target: dev` for this reason (see "Local dev" above); when building
> by hand, always name the stage you want: `docker build --target dev .` for the watch-mode dev
> image, `docker build --target runtime .` for the production image. Never rely on the default.

Build and run the production image standalone:

```bash
docker build --target runtime -t harnesslens-backend .
docker run --rm -p 3000:3000 \
  -e DATABASE_URL=postgres://harnesslens:harnesslens@<reachable-postgres-host>:5432/harnesslens \
  -e PORT=3000 \
  harnesslens-backend
```

## Running tests

Three tiers, in increasing order of what they need:

| Tier | Command | Needs |
|---|---|---|
| Unit | `npm test` | Nothing — pure Vitest, no DB. |
| Integration | `npm run test:integration` | Docker (each spec starts its own ephemeral `@testcontainers/postgresql` instance). Runs everything under `test/e2e/**/*.e2e-spec.ts` and `test/integration/**/*.int-spec.ts`. |
| Live proof | `./scripts/run-live-proof.sh` | Docker + docker-compose. Brings up the full `docker-compose.yml` stack (fresh Postgres volume, freshly built `dev`-stage image), waits for `/health` to respond, runs the full `test/e2e` suite, then always tears the stack down (`docker compose down -v`), even on failure. |

`npm run typecheck` and `npm run build` (`tsc --noEmit` / `nest build`) have no runtime
dependencies.

The full proof-scenario list this exercises is documented in
`test/live/manifest.json` and the execution plan's Live Verification Strategy section: basic-tier
submission golden/negative paths, `__proto__`-dimension rejection, verified-tier signature
golden/negative paths, private-tier ownership golden/negative paths, and rate-limit recovery.

> **Known gap:** `test/e2e/*.e2e-spec.ts` specs each provision their own throwaway Testcontainers
> Postgres in `beforeAll` and compile the NestJS module in-process — they do not route HTTP
> requests through the `docker-compose.yml` `api` container itself. `run-live-proof.sh` therefore
> proves two things together (the compose stack boots correctly — healthchecks, migration-before-
> api ordering — *and* the full behavioral suite passes) but does not yet prove that traffic
> flowing through the compose-built `api` container specifically exercises this behavior end to
> end. Wiring the e2e suite to run against the already-running compose `api` container over HTTP
> is a reasonable fast-follow, not done here to avoid rewriting every existing e2e spec file
> outside this phase's scope.

## Trust-tier model (as shipped)

Two independent axes, both live:

**Submission trust tier** (set per-submission, on `POST /submissions`):
- **basic** (default) — unsigned, self-reported. Any `repoId` never seen before auto-provisions an
  `accounts` row (`org_name` = the `org` segment of `repoId`) and a `repos` row
  (`visibility: 'public'`) — no pre-registration required, mirroring the existing leaderboard's
  self-reported model. Returned as `verified: false`.
- **verified** — the same `POST /submissions` payload, additionally carrying `keyId` + `signature`.
  The server reconstructs the canonical payload itself (see "Canonical payload contract" below)
  and verifies it with Ed25519 against a previously registered, non-revoked signing key for that
  `keyId`. An invalid signature is rejected outright (400 + `rejected_submissions` audit row) —
  never silently accepted as unsigned. Returned as `verified: true`.

**Repo visibility tier** (set per-repo, via `PATCH /accounts/:accountId/repos/:repoId/visibility`):
- **public** (default) — readable by anyone via `GET /repos`, `GET /repos/:org/:repo`,
  `GET /repos/:org/:repo/history`.
- **private** — readable only by the owning account's holder, authenticated via
  `Authorization: Bearer <apiKey>`. Two independent isolation layers enforce this: (a) every
  controller path checks the authenticated account owns the resource before returning it, and
  (b) `QueryService.getPrivateHistory` always requires and applies an `accountId` filter in its
  `WHERE` clause — there is no code path that queries private submissions without it. A private
  repo and a repo that never existed return an identical 404 (never 403, never distinguishable).

**Account authentication:** account creation (`POST /accounts`) returns a raw bearer API key
exactly once; only its SHA-256 hash is ever persisted. That key authenticates
`Authorization: Bearer <key>` on all account-scoped write/read endpoints (signing-key
registration/revocation, repo visibility toggling, private-tier queries). It is separate from
Ed25519 payload signing: the API key authenticates *the account holder*; the Ed25519 signature
authenticates *an individual submission's verified-tier claim*.

### Evidence endpoint (`GET /submissions/:id/evidence`)

Lets a third party independently re-verify a signed submission's signature, without trusting the
server's own "signature valid" claim. Returns a field-whitelisted response (never a raw entity):
`id, repoId, score, level, dimensions, checks, frameworkMapping, commitSha, scannedAt, verified,
signature, keyId, publicKey` — `publicKey` is the registered signing key looked up by the
submission's `keyId`, so a caller can reconstruct the canonical payload from the other fields
(same shape as the "Canonical payload contract" below) and verify `signature` against it locally
with `crypto.verify`, entirely independent of this server.

Respects the same private-repo visibility model as `GET /repos/:org/:repo`: unauthenticated and
non-owning callers get an argument-less 404 for a private repo's submission, an unknown submission
id, and a malformed (non-UUID) submission id — all three are intentionally indistinguishable. The
owning account (via `Authorization: Bearer <apiKey>`) gets 200. A submission whose signing key was
later revoked still returns its historical signature/payload/publicKey as originally stored —
revocation is not retroactive on this read path.

**Field order is not guaranteed.** `dimensions`, `checks`, and `frameworkMapping` in this
response are sourced directly from `jsonb` columns, which do not preserve original key insertion
order. This endpoint is display-only — it never re-serializes these fields into a canonical form.
A caller reconstructing a canonical payload to verify `signature` locally must rebuild each field
in the fixed key order documented in "Canonical payload contract" above rather than assume the
raw response body's own key order — exactly what `buildCanonicalPayload` (and the `harnesslens`
CLI's `verify-package` command, which calls it) already does.

### Known v1 limitations (not silently hidden)

- **No rate limiting on `POST /accounts`, signing-key, or repo-visibility endpoints** — only
  `POST /submissions` and `POST /submissions/:id/accreditations` are guarded by `@nestjs/throttler`
  (`ThrottlerGuard`), sharing the same `SUBMIT_RATE_LIMIT_PER_MIN` bucket. Account/signing-key/
  visibility endpoints (including the new accreditor-identity ones) are lower-volume,
  authenticated-write paths, but are not yet rate-limited.
- **No endpoint to list/discover a repo's internal UUID.** `PATCH
  /accounts/:accountId/repos/:repoId/visibility` takes the repo's internal UUID primary key, not
  its `org/repo` string — there is currently no `GET /accounts/:accountId/repos` (or similar)
  endpoint to look that UUID up. An account holder who only knows their `repoId` string (e.g. from
  the auto-provisioning flow) currently has no API-exposed way to discover the UUID they need for
  the visibility-toggle call.
- **Account/repo org-squatting**: a never-seen `org_name` can be auto-provisioned by *any* basic-
  tier submission before the real org ever calls `POST /accounts`, which then 409s on that
  `org_name`. Not solved here — see the execution plan's Risks table.
- **Hosting/cloud provider is not chosen.** This package defines the app and its local/container
  packaging only.

## Accreditation

Structurally separate from this package's own trust-tier model: an *accreditor* is a distinct
identity from an *account* (a new `accreditors` table, never a role flag on `accounts`), and all
pass/fail evaluation logic lives entirely outside `backend/`, in the separate `accreditor/`
reference-implementation package at the repo root (its own `package.json`, no dependency on this
one — see that package's own README). `backend/` only registers accreditor identities, verifies
an already-computed, already-signed accreditation record against a submission's evidence, and
serves it back — it never computes or claims a pass/fail verdict of its own.

### Accreditor identity (`POST /accreditors`, `POST`/`DELETE /accreditors/:id/signing-keys`)

- `POST /accreditors` — intentionally unauthenticated (mirrors `POST /accounts`): issues a raw
  bearer API key exactly once in the response; only its SHA-256 hash is ever persisted
  (`accreditors.api_key_hash`). A duplicate `name` is rejected with 409.
- `POST /accreditors/:accreditorId/signing-keys` / `DELETE
  /accreditors/:accreditorId/signing-keys/:keyId` — guarded by a dedicated
  `AccreditorApiKeyGuard` (never reuses the account-holder `ApiKeyGuard`), plus a
  tenant-isolation check: the authenticated accreditor (resolved from `Authorization: Bearer
  <apiKey>`) must match the `:accreditorId` route param or the request is rejected with 403.
  Revoking a `keyId` that belongs to a different accreditor is indistinguishable from revoking
  one that never existed at all — both return 404 (the same `WHERE keyId AND accreditorId`-scoped
  update pattern `SigningKeysService.revoke` already established for account-holder keys).

### Accreditation write path (`POST /submissions/:id/accreditations`)

Throttled by the same `ThrottlerGuard` + `SUBMIT_RATE_LIMIT_PER_MIN` bucket `POST /submissions`
uses (no new env var, no new `ThrottlerModule` registration). Rejects outright (400, a single
generic "invalid signature" reason shared across every signing-key-related failure, so a caller
can never use response content as an oracle) when: the referenced submission doesn't exist or has
no per-check evidence (`checks: null`); the claimed `keyId` doesn't exist, is revoked, or belongs
to a different `accreditorId` than the one claimed in the request body — the same
key-bound-to-identity discipline the 2026-08-14 verified-tier CRITICAL bug established as
non-negotiable for this codebase, applied here from the first commit; or the reconstructed
canonical accreditation payload's signature doesn't verify against that key. The server never
accepts a client-supplied canonical string — it always rebuilds it itself
(`backend/src/accreditation/canonical-accreditation-payload.ts`) from the already-validated
request fields before verifying, and never auto-provisions an unknown accreditor or key (an
unknown `accreditorId`/`keyId` is rejected, not registered on the fly). Accreditation records are
insert-only/append-only — there is no update or delete endpoint, and multiple accreditors (or the
same one, re-run) may issue separate records against the same submission.

### Accreditation read endpoints (`GET /accreditations/:id`, `GET /submissions/:id/accreditations`)

Same field-whitelisted, visibility-aware pattern as the Evidence endpoint above. Returns:
`id, submissionId, accreditorId, profileId, profileVersion, verdict, breakdown, issuedAt,
signature, keyId, publicKey` — `publicKey` is denormalized from the signing key looked up by
`keyId` (same reasoning as the Evidence endpoint's own `publicKey` field: lets `accreditor
verify-accreditation` verify a fetched record's signature from this single response, without a
second round trip). Guarded by `OptionalApiKeyGuard`; respects the same private-repo visibility
model as `GET /submissions/:id/evidence`: an unknown/malformed id and a private repo's
accreditation the caller doesn't own are intentionally indistinguishable (404, never 403). `GET
/submissions/:id/accreditations` returns an empty array (never a 404) for a visible submission
that has no accreditation records yet. As with the Evidence endpoint, a later key revocation is
not retroactive — an already-issued accreditation keeps its originally-stored
signature/payload/publicKey unchanged.

### Known limitations (not silently hidden)

- **No rate limiting on `POST /accreditors` or the signing-key registration/revocation
  endpoints** — same gap as the account-holder equivalents above; only the accreditation write
  path is throttled.
- **`breakdown` is schema-agnostic** (`jsonb`, `unknown` on the backend) — its shape is entirely
  owned by whichever accreditor/profile produced it and is not validated against a fixed schema
  server-side. Canonicalizing it for signature verification needed a recursive,
  sort-keys-then-serialize-directly implementation (rather than the fixed field-by-field rebuild
  the submission payload uses) to survive `jsonb` key reordering, a `__proto__`/integer-key V8
  enumeration collision, and an `undefined`/`null` collision found and fixed before this surface
  ever shipped — see
  `docs/decisions/2026-08-21-accreditation-canonical-payload-serialization-decision.md`.
- **No endpoint to list an accreditor's own signing keys or issued accreditations** — mirrors the
  same missing list/discovery gap already documented for account-holder repos above.

## Org rollup endpoint (`GET /orgs/:org/rollup`)

Aggregates all of `:org`'s currently-visible-to-the-caller repos' latest submissions into one
summary, conceptually mirroring `runMultiRepoAudit`'s `MultiRepoRollup` shape (`src/multi-repo.ts`,
the `harnesslens` CLI) — reimplemented independently in Postgres
(`backend/src/orgs/org-rollup.service.ts`), not shared code (no npm workspace link exists between
the CLI and this package).

**Request:** `GET /orgs/:org/rollup`, optional `Authorization: Bearer <apiKey>` header (the same
`OptionalApiKeyGuard` the Query API's other read endpoints use — a missing or malformed header
degrades to unauthenticated, never 401/500). `:org` is rejected with 400 if it contains a control
character or exceeds 256 characters — turns a client typo into a clean 400 instead of a masked
Postgres encoding error.

**Response (200):**

```ts
interface OrgRollup {
  org: string;
  repoCount: number;
  averageScorePercent: number;
  averageLevelIndex: number;
  levelCounts: Record<string, number>;
}
```

Only each repo's latest submission is counted (the same `ORDER BY ... scanned_at DESC,
submitted_at DESC` tie-break `listPublicLatest` uses); `averageScorePercent` and
`averageLevelIndex` are rounded to 2 decimal places.

**Visibility:** unauthenticated and non-owning callers see only `org`'s public repos folded into
the rollup. A caller authenticated via `Authorization: Bearer <apiKey>` whose account owns `org`
(`req.account.orgName === org`) additionally sees that org's own private repos folded in —
mirrors the private-tier read pattern described in "Trust-tier model" above. Enforced at two
independent layers: the controller's `orgName === org` check, and the SQL query's own
`r.account_id = $2` predicate — never by either layer alone.

**Empty-org-state contract (404, argument-less, identical response shape across all three
cases):**
- an org that has never been seen (no `accounts` row for that org name)
- an org that exists but has zero currently-visible repos (e.g. registered via `POST /accounts`
  but never received a submission)
- an org whose only repos are private, and the caller doesn't own it (unauthenticated, or
  authenticated as a different account)

These three cases are intentionally indistinguishable — the same rule the Query API already
applies per-repo (`GET /repos/:org/:repo`), generalized to the org level. A 200 response only
occurs when `repoCount >= 1`.

**Known limitation:** this endpoint has no relationship to `harnesslens multi`/`runMultiRepoAudit`
beyond conceptual field-name parity (`repoCount`, `averageScorePercent`, `averageLevelIndex`, and
`levelCounts` are proven byte-identical for the same logical input by a golden-file parity test) —
running `harnesslens multi` locally does not populate this endpoint; only real
`POST /submissions` traffic does.

## Canonical payload contract

Implemented client-side by the `harnesslens` CLI (`harnesslens keygen`/`submit --sign`/
`verify-package` — see the root `README.md`) and available for any other client wanting to
implement verified-tier signing. The server never accepts a client-supplied "canonical string" —
it always rebuilds this exact string itself from the already-validated submission fields before
verifying a signature against it (`src/signing/canonical-payload.ts`):

```ts
interface CanonicalSubmissionFields {
  repoId: string;
  score: number;
  level: { index: number; name: string };
  dimensions: Array<{ id: string; title: string; earned: number; max: number; percent: number }>;
  /** Optional -- omitted entirely from the canonical string when undefined, so a submitter who
   * never adopts checks[] produces the exact same byte string as before this field existed. */
  checks?: Array<{
    id: string; dimension: string; title: string; points: number; earned: number; passed: boolean;
    evidence: string;
  }>;
  frameworkMapping: Record<string, { nistFunctions: string[]; owaspIds: string[] }>;
  commitSha: string;
  scannedAt: string;
}
```

`buildCanonicalPayload(fields)` produces a single `JSON.stringify(...)` of an object with exactly
this key order — `repoId, score, level, dimensions, checks, frameworkMapping, commitSha,
scannedAt` (`checks` present only when `fields.checks !== undefined`) — with `frameworkMapping`'s
own keys sorted alphabetically first, and each `frameworkMapping` entry's own nested keys always
serialized in the fixed order `nistFunctions, owaspIds` — never passed through as-is — because a
value read back from the `submissions` table's `frameworkMapping` `jsonb` column does not
preserve its original key insertion order. The same logical payload always produces a
byte-identical canonical string, which is what gets Ed25519-signed:

- **Keys:** exchanged as base64-encoded raw 32-byte Ed25519 public keys (registered via `POST
  /accounts/:accountId/signing-keys`) and base64-encoded raw 64-byte signatures (submitted as
  `signature` on `POST /submissions`, alongside the registered key's `keyId`).
- **Signing:** `crypto.sign(null, Buffer.from(canonicalPayload, 'utf8'), privateKeyObject)` on the
  client, base64-encoded.
- **Verification (server, `src/signing/ed25519.ts`):** the raw public key is wrapped into a JWK
  (`{ kty: 'OKP', crv: 'Ed25519', x: <base64url> }`) and verified with Node's native
  `crypto.verify` — no third-party signing library on either side is required, but a client SDK is
  free to use one as long as it produces a standard raw Ed25519 signature over the exact canonical
  string above.

## Out of scope (unchanged from the RFC/execution plan)

- Choosing/configuring a hosting or cloud provider.
- CI workflow wiring (`.github/workflows/*.yml`) for this package.
- A general-purpose client SDK for third-party languages/runtimes beyond the `harnesslens` CLI
  itself — this README documents the wire contract so one can be built; the `harnesslens` CLI
  (`harnesslens keygen`/`submit --sign`/`verify-package`, see the root `README.md`) is the one
  first-party client that implements it end to end (key generation, signing, submission, and
  independent signature re-verification).
- Splitting the Submission API and Query API into separately deployable services.
- Postgres row-level security for tenant isolation (mandatory-`WHERE`-clause scoping is used
  instead — see the execution plan's Alternatives section).
