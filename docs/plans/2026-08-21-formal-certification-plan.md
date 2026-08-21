# Formal ISO/Accreditation-Style Certification — Decision RFC + Execution Plan

> **For Claude:** REQUIRED: Follow this plan phase-by-phase using TDD once approved for BUILD.
> **Design:** See `docs/plans/2026-08-21-formal-certification-design.md` for the full RFC
> (Purpose, Current State, Requirements/Constraints/Out of Scope, what a verdict means, who issues
> it and why, guardrail reconciliation, Architecture, Data Flow, Error Handling, Testing Strategy,
> Questions Resolved). This plan turns that design's recommendation into ordered, buildable phases.
> It does not re-litigate any settled direction from the design — in particular, "who issues the
> verdict" (a separate `accreditor/` package, never `harnesslens` itself) and "does the guardrail
> spec change" (no) are closed decisions, not open questions for BUILD to revisit.

**Goal:** Scope and build a genuine, machine-checkable, independently-signed pass/fail
accreditation mechanism against a versioned NIST-AI-RMF/OWASP-Agentic-Top-10 coverage profile,
issued by a new, separate, explicitly-non-official `accreditor/` reference package that consumes
`harnesslens`'s already-shipped signed evidence packages — without `harnesslens` itself ever
computing, storing, or claiming a certification verdict of its own, and without loosening
`no-certification-claims.spec.ts`.

**Architecture:** Two new, independent surfaces, in this order: (1) a defensive guardrail-parity
pass over the existing backend (Phase 0 — no functional change), (2) a new backend module
`backend/src/accreditation/` mirroring the already-hardened `accounts`/`signing-keys`/
`submissions` identity-and-signing pattern for a second identity class (accreditors), and (3) a
new, standalone top-level package `accreditor/` (mirrors `leaderboard/`'s and `backend/`'s
existing precedent of separate, unlinked packages in this monorepo) containing the pure profile
evaluator and its own CLI. `harnesslens`'s own `src/**` CLI and scanner are not modified anywhere
in this plan.

**Tech Stack:** Backend: NestJS 11 + TypeORM 0.3 + PostgreSQL + `class-validator`/
`class-transformer` + `node:crypto` Ed25519 — identical to the existing `backend/package.json`,
no new dependencies. `accreditor/`: `node:crypto`, `node:fs`, `node:os`, `node:path`, built-in
`fetch` — new package, `"dependencies": {}`, mirroring the `harnesslens` CLI's existing
zero-runtime-dependency convention.

**Prerequisites:** `docs/plans/2026-08-19-evidence-package-plan.md` is merged and its
`checks[]`-bearing evidence package end-to-end path (`harnesslens keygen`/`submit --sign`/
`verify-package`, `GET /submissions/:id/evidence`) is live and working — the accreditation
criteria in this plan are only computable because per-check evidence exists on a submission.
`backend/`'s existing `accounts`/`signing-keys` identity pattern (Phase 3 of the live-hosted-backend
build) is the pattern every accreditor-identity task below mirrors line-for-line. Local dev
requires `cd backend && docker compose up -d --wait`.

**Durable Decisions:**
1. **`no-certification-claims.spec.ts` (root) is never modified** by this plan — zero-diff. See
   design doc's "Reconciling With no-certification-claims.spec.ts".
2. **Accreditor identity is a fully separate table/module, never a role flag on `accounts`.**
   Mirrors the evidence-package plan's Durable Decision 6 reasoning (separate service to avoid
   touching every existing `accounts`/`signing-keys` call site and guard with new conditional
   logic on an already-twice-security-hardened surface).
3. **Accreditor signing-key verification MUST bind the key to the claimed `accreditorId` from the
   first commit** — this is the exact property whose absence in the original submission
   signing-key path caused a real CRITICAL bug (2026-08-14 decision). This plan does not get a
   remediation cycle to "discover" this; Task 2.1's tests assert it directly as a golden-path
   requirement, not a follow-up fix. This binding discipline starts at **registration time, not
   just verification time**: `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` are guarded by a
   new `AccreditorApiKeyGuard` (Task 1.2) plus the same `req.accreditor?.id !== accreditorId`
   tenant-isolation check `SigningKeysController` already uses — without it, anyone could register
   their own key against a victim `accreditorId` and Task 2.1's account-binding check would
   trivially pass, because the attacker created that exact binding themselves. (Fixed here per
   fresh-review BLOCKING finding — see "Fresh Review Resolution" below.)
4. **`accreditor/` is a new top-level package, structurally separate from `harnesslens`'s own
   `package.json`** — no workspace link, no shared import, same "duplicate but golden-string-tested
   for parity" discipline the evidence-package plan already used between `backend/` and the CLI's
   own `canonical-payload.ts`.
5. **v1 ships exactly one profile: `nist-owasp-baseline-v1`.** Coverage-completeness criterion
   only (see design doc) — not a score threshold. Additional profiles are an explicit, additive,
   future extension point (new profile module + new `profileId`), never a mutation of an existing
   profile's already-issued verdicts.
6. **An accreditation record is immutable and append-only** — multiple accreditors (or the same
   one, re-run) may issue separate records against the same submission; there is no
   upsert/single-record-per-submission constraint, and no automatic re-evaluation trigger.
7. **A submission with no `checks[]` cannot be evaluated.** `evaluateProfile` and the accreditation
   write path fail loud with an explicit reason — never silently pass or fail an evidence-less
   submission.
8. **Accreditor signing-key revocation is not retroactive**, identical policy to submission
   signing-key revocation — already-issued accreditation records keep their originally-stored
   signature/payload/publicKey.
9. **`GET /accreditations/:id` and `GET /submissions/:id/accreditations` respect the referenced
   submission's repo visibility** — same 404-not-403, indistinguishable-from-never-existed
   contract as `GET /submissions/:id/evidence`.
10. **`backend/src/no-certification-claims.spec.ts` (Phase 0, new) excludes
    `backend/src/accreditation/**`** — every other backend module stays guarded exactly like the
    root spec guards `src/**`.

---

## Fresh Review Resolution

An independent plan-gap-reviewer pass (no access to prior planning reasoning, only these saved
docs + the real codebase) returned 1 BLOCKING and 2 ADVISORY findings, all accepted and fixed
in place in both this plan and the design doc:

- **Accepted (BLOCKING) — missing `AccreditorApiKeyGuard`:** the original Task 1.2 said to mirror
  `SigningKeysController` "exactly" but never created an authentication guard for the new
  `Accreditor` identity, and `ApiKeyGuard` is hardcoded to the `Account` entity
  (`backend/src/auth/api-key.guard.ts:5,22`) so it cannot be reused. As written,
  `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` would have been unauthenticated, letting an
  attacker register their own key against any victim `accreditorId` and trivially pass Task 2.1's
  account-binding check. Fixed: Task 1.2 now creates `AccreditorApiKeyGuard`
  (`backend/src/accreditation/auth/accreditor-api-key.guard.ts`), wired into
  `accreditors.controller.ts`'s signing-key routes with the same tenant-isolation check pattern.
  Durable Decision 3, the Behavior Contract, Edge-case catalog, Purity boundary map, Phase 1 exit
  criteria, and Risks table are all updated to reflect it.
- **Accepted (ADVISORY) — package naming contradicted its own rationale:** the proposed
  `accreditor/` package name `harnesslens-accreditor-reference` was branded exactly the way its own
  stated rationale said to avoid. Fixed: renamed to `agentic-accreditation-reference` throughout the
  design doc, kept as an unapproved/cosmetic Recommended Default (see design's Assumption Ledger).
- **Accepted (ADVISORY) — throttling asymmetry left unaddressed:** `POST /submissions` is the only
  existing throttled write endpoint in this codebase; the plan's Live Verification Strategy had
  silently marked the two new public write endpoints "not applicable" for stress/rate-limit
  handling without examining that precedent. Fixed: design doc's new "Throttling Posture For New
  Endpoints" section makes an explicit, evidence-grounded call — `POST /accreditors` stays
  unthrottled (mirrors the existing unthrottled `POST /accounts` precedent), `POST
  /submissions/:id/accreditations` gets the same `ThrottlerGuard` treatment as `POST /submissions`
  (new Task 2.4 below). Nothing was rejected in this review pass.

---

## Critical-Path Verification Design

`VERIFICATION_RIGOR=critical_path` applies (new signing/key-management identity class, a
pass/fail verdict with real-world consequence if forged, tenant-visibility extension). Consolidated
here; each item's tests are placed inline in the phase tasks below.

### Behavior contract
- `evaluateProfile(evidence, profile)` — pure, deterministic. Same `(evidence, profile)` input
  always produces the same `{ verdict, breakdown }`. Throws (fails loud, caught by the CLI as a
  structured error, never a silent PASS/FAIL) only when `evidence.checks` is `null`/`undefined` —
  there is nothing to evaluate. Never mutates its inputs.
- `AccreditationsService.create(dto)` — rejects (never partially accepts) when: the referenced
  `submissionId` doesn't exist; the referenced submission has `checks: null`; the accreditor
  signing key doesn't exist, is revoked, or its `accreditorId` doesn't match the claimed
  `accreditorId`; the reconstructed canonical payload's signature doesn't verify. Never performs a
  provisioning write (accreditors must already be registered, mirroring the read-only
  account-resolution fix from the 2026-08-14 decision).
- `AccreditationEvidenceService.getAccreditation(id, requestingAccountId)` — returns `null` (never
  throws) for: non-UUID `id`, unknown `id`, and a private repo's accreditation when
  `requestingAccountId` doesn't own the referenced submission's repo. Returns the full record
  otherwise.
- `AccreditorSigningKeysService.register`/`.revoke` — byte-identical pattern to
  `SigningKeysService`: `.revoke` is a single scoped `WHERE keyId AND accreditorId` update: a
  wrong-accreditor `keyId` and a nonexistent `keyId` are indistinguishable (`affected: 0`). Never
  called except behind `AccreditorApiKeyGuard` + the controller's tenant-isolation check — the
  service itself does not re-verify caller identity, exactly like `SigningKeysService`.
- `AccreditorApiKeyGuard.canActivate` — byte-identical pattern to `ApiKeyGuard`, scoped to the
  `Accreditor` repository instead of `Account`: rejects (`UnauthorizedException`, never queries the
  repository) when the `Authorization` header is missing or not `Bearer `-prefixed; rejects
  (`UnauthorizedException`) when the hashed token matches no registered accreditor; attaches the
  resolved accreditor to `request.accreditor` and returns `true` otherwise. Never mutates any
  entity.
- `accreditor verify-accreditation(id, apiUrl)` — `valid: true` **iff** the fetched record has both
  a `signature` and a `publicKey`, and locally reconstructing the canonical payload and verifying
  it against that signature/key succeeds. Never throws for a 404, an unsigned record, or a
  malformed/adversarial response body (null, array, missing fields, non-base64 `publicKey`) —
  always returns a structured `{ valid: false, reason }`, mirroring the exact checklist in
  `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md`.

### Edge-case catalog
| Case | Expected behavior | Covered by |
|------|--------------------|------------|
| Submission has no `checks[]` | `evaluateProfile` throws a structured error; CLI reports "no per-check evidence to evaluate", exits 1, never submits a record | Task 3.1, Task 4.1 |
| All 4 NIST functions covered, zero at-risk OWASP ids | `verdict: 'pass'` | Task 3.1 |
| Exactly one NIST function has zero passing checks among its mapped dimensions | `verdict: 'fail'`, breakdown names the uncovered function | Task 3.1 |
| Exactly one OWASP id's every mapped dimension has zero passing checks | `verdict: 'fail'`, breakdown names the at-risk id | Task 3.1 |
| A single check's `passed` flips from `false` to `true`, and it was the last chance to cover a function/id | Verdict flips from `fail` to `pass` (sensitivity property) | Task 3.1 |
| Accreditation signed with an accreditor key belonging to a DIFFERENT `accreditorId` than claimed | Rejected outright (`invalid signature` / account-mismatch), same class as the 2026-08-14 CRITICAL bug, pre-empted not discovered | Task 2.1 |
| Accreditor signing key revoked before submission | Rejected outright | Task 2.1 |
| `breakdown` altered after signing | Canonical string changes; signature verification fails (tamper-evidence) | Task 2.1 |
| `GET /accreditations/:id` for unknown id | 404 | Task 2.3 |
| `GET /accreditations/:id` for malformed (non-UUID) id | 404, never 500, DB never queried | Task 2.3 |
| `GET /accreditations/:id` for a private repo's accreditation, non-owning caller | 404, indistinguishable from unknown | Task 2.3 |
| `GET /accreditations/:id` for a private repo's accreditation, owning caller | 200, full record | Task 2.3 |
| `accreditor verify-accreditation` against a JSON-array response body | `{ valid: false, reason }`, never a crash, never a false pass (same `Array.isArray()` guard already learned once) | Task 4.2 |
| `accreditor verify-accreditation` against a `null` response body | `{ valid: false, reason }` | Task 4.2 |
| `accreditor evaluate --submit` with no local accreditor key file | Fails loud, message points at `accreditor keygen` | Task 4.1 |
| Two different accreditors evaluate the same submission and disagree | Both records persist independently; no conflict, no upsert | Task 2.1 |
| `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` with no/malformed `Authorization` header | 401, `AccreditorSigningKeysService` never called, repository never queried | Task 1.2 |
| `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` authenticated as accreditor A but targeting a different `:accreditorId` (B) in the route param | 403, same tenant-isolation check `SigningKeysController` already applies, `AccreditorSigningKeysService` never called | Task 1.2 |
| `POST /accreditors` (registration) called with no `Authorization` header | 201, succeeds — registration is intentionally unauthenticated, mirrors `POST /accounts` | Task 1.1 |
| More than `SUBMIT_RATE_LIMIT_PER_MIN` requests to `POST /submissions/:id/accreditations` from one IP in 60s | 429, no accreditation row written for the 429 itself | Task 2.4 |
| `POST /accreditors` called repeatedly (no rate limit) | Succeeds every time — deliberately unthrottled, mirrors `POST /accounts`'s existing posture | Task 1.1 |
| A repo whose evidence has zero checks mapped to a given OWASP id anywhere (no dimension in scope touches it) | That id is not counted as at-risk (there is nothing to be at-risk about) — only ids that actually appear in the submission's own crosswalk are evaluated | Task 3.1 |

### Provable properties
1. `evaluateProfile` is pure — identical `(evidence, profile)` input always yields byte-identical
   `{ verdict, breakdown }` output (Task 3.1, plain-assertion unit tests, no mocks).
2. Verdict sensitivity: flipping the `passed` flag of the single check that was the sole coverage
   for a function/id flips the aggregate verdict (Task 3.1).
3. Any single-byte change to a signed accreditation's `breakdown`/`verdict`/`profileId`/
   `profileVersion`/`submissionId`/`issuedAt` changes the canonical string and invalidates the
   signature (Task 2.1, mirrors evidence-package's Provable Property 3).
4. `AccreditationsService.create` never accepts a signature whose key's `accreditorId` doesn't
   match the claimed `accreditorId` — the exact property whose absence caused the 2026-08-14
   CRITICAL bug, tested directly here rather than found later (Task 2.1).
5. `AccreditationEvidenceService.getAccreditation` never calls its repository's `findOne` for a
   non-UUID `id` (Task 2.3, asserted via mock call-count).
6. `AccreditorApiKeyGuard.canActivate` never calls the `Accreditor` repository's `findOneBy` for a
   missing/malformed `Authorization` header (Task 1.2, asserted via mock call-count, mirrors
   `api-key.guard.spec.ts`'s existing assertion for `ApiKeyGuard`).
7. `accreditor/src/no-leaked-certification-claims.spec.ts` proves certification language is absent
   from `src/**`, `backend/src/submissions/**`, `backend/src/query/**`, `README.md`,
   `ARCHITECTURE.md` at every commit going forward (Task 5.1) — a standing regression guard, not a
   one-time check.

### Purity boundary map
| Function | Purity | Notes |
|----------|--------|-------|
| `evaluateProfile` | Pure | No I/O; deterministic; plain-assertion unit tests only. |
| `buildAccreditationCanonicalPayload` | Pure | Mirrors `buildCanonicalPayload`'s discipline exactly. |
| `AccreditationsService.create` | Impure (reads `accreditorSigningKeysRepo`/`accreditorsRepo`/`submissionsRepo`, writes `accreditationsRepo`) | Read-only resolution of accreditor/submission identity before the one insert — no provisioning writes, mirrors the 2026-08-14 fix. |
| `AccreditationEvidenceService.getAccreditation` | Impure (reads `accreditationsRepo`/`submissionsRepo`) | The `isUUID` short-circuit is pure and runs before any I/O. |
| `AccreditorsService.register` / `AccreditorSigningKeysService.register`/`.revoke` | Impure (DB) | Byte-identical shape to `AccountsService`/`SigningKeysService`. |
| `AccreditorApiKeyGuard.canActivate` | Impure (reads `accreditorsRepo`) | Byte-identical shape to `ApiKeyGuard`, scoped to `Accreditor` instead of `Account`; missing/malformed header short-circuits before any DB read. |
| `accreditor keys.ts` (`generateAndSaveAccreditorKey`/`loadAccreditorKey`) | Impure (filesystem) | Mirrors `src/keys.ts` exactly; only function in `accreditor/` that writes a secret to disk. |
| `accreditor evaluate` CLI command | Impure (network fetch for evidence; pure `evaluateProfile` call; optional network POST) | Thin orchestration only. |
| `accreditor verify-accreditation` CLI command | Impure (network fetch) | `fetchImpl` injectable for pure unit testing, mirrors `verify-package`. |

### Verification strategy
- **Unit (pure logic):** `evaluate.spec.ts`, `canonical-accreditation-payload.spec.ts`,
  `no-leaked-certification-claims.spec.ts`, `accreditors.service.spec.ts`,
  `accreditor-signing-keys.service.spec.ts`, `accreditor-api-key.guard.spec.ts`,
  `accreditations.service.spec.ts`, `accreditation-evidence.service.spec.ts`, `keys.spec.ts`,
  `cli.spec.ts` — no DB, no Docker, run on every `npm test` in each respective package.
- **Integration (real Postgres, ephemeral Testcontainers):** new `accreditation` schema
  assertions, `accreditations.e2e-spec.ts` (golden-path + all rejection cases from the edge-case
  catalog above), `accreditations-rate-limit.e2e-spec.ts` (429 handling for
  `POST /submissions/:id/accreditations`) — `cd backend && npm run test:integration`.
- **Live (full compose stack):** extend `backend/scripts/run-live-proof.sh`'s manifest with the new
  accreditation proof scenarios (golden-path issue + verify, account-mismatch rejection,
  private-repo visibility parity).
- **Manual end-to-end (cross-package, cross-process):** Phase 6's Task 6.3 — the only step that
  runs the actual `accreditor` CLI binary against the actual running `backend/` compose stack,
  proving the two independently-maintained canonical-payload implementations genuinely agree.

---

## Phase Dependency Map

- **Phase 0** (guardrail parity): depends on nothing new. Creates:
  `backend/src/no-certification-claims.spec.ts`. Enables every later backend phase to add new
  modules under a standing guardrail from day one instead of retrofitting it.
- **Phase 1** (accreditor identity — accounts + signing keys): depends on Phase 0 only
  (guardrail must exist before new backend code lands). Creates: `accreditors`,
  `accreditor_signing_keys` tables/entities/migration, `POST /accreditors` (unauthenticated,
  mirrors `POST /accounts`), `POST/DELETE /accreditors/:id/signing-keys` (authenticated by the new
  `AccreditorApiKeyGuard` + tenant-isolation check, mirrors `SigningKeysController`). Enables
  Phase 2 (needs a registered accreditor + key to sign against).
- **Phase 2** (accreditation write + read surfaces): depends on Phase 1's accreditor identity and
  the already-shipped `GET /submissions/:id/evidence` contract. Creates: `accreditations` table/
  migration, `POST /submissions/:id/accreditations` (throttled via `ThrottlerGuard`, mirrors
  `POST /submissions`), `GET /accreditations/:id`, `GET /submissions/:id/accreditations`. Enables
  Phase 4 (CLI needs a real endpoint to call).
- **Phase 3** (pure profile evaluator, `accreditor/` package core): depends on nothing from
  Phases 0–2 (pure logic operating on the evidence shape the evidence-package work already
  defined). Creates: `evaluateProfile`, the `nist-owasp-baseline-v1` profile,
  `buildAccreditationCanonicalPayload`. Enables Phase 4.
- **Phase 4** (`accreditor/` CLI — keygen/evaluate/verify-accreditation): depends on Phase 2's live
  endpoints and Phase 3's pure evaluator. Creates: the full end-to-end reference-implementation
  loop.
- **Phase 5** (guardrail + disclaimers for `accreditor/` itself): depends on Phase 4's package
  existing (there must be copy/README to guard). Creates:
  `accreditor/src/no-leaked-certification-claims.spec.ts`, disclaimer copy.
- **Phase 6** (docs + final cross-package proof): depends on all prior phases. Updates
  `ARCHITECTURE.md`'s Future-direction status note; runs the manual end-to-end proof.

---

## Phase 0: Guardrail parity for `backend/src/**` (defensive, no functional change)

> **Exit Criteria:** `backend/src/no-certification-claims.spec.ts` exists, passes today (before
> any accreditation code exists), and fails if certification language were ever introduced into
> `backend/src/**` (proven by the spec's own negative-case test, same pattern as the root spec's
> "flags a constructed claim" test). `cd backend && npm test` passes.

**Files:**
- Create: `backend/src/no-certification-claims.spec.ts`

**Tasks:**
1. Write the spec, walking `backend/src/**/*.ts` (excluding `*.spec.ts` and, once it exists later
   in this plan, `backend/src/accreditation/**`), reusing the exact forbidden-phrase regex from
   `src/no-certification-claims.spec.ts` verbatim (do not redefine a "close enough" variant).
2. Add the same negative-case test ("flags a constructed 'Verified Secure' claim") and the same
   allowlist tests ("does not flag existing legitimate uses of 'verified'") the root spec already
   has, so this spec has equal proof-of-correctness to the one it mirrors.
3. Run `cd backend && npx vitest run src/no-certification-claims.spec.ts` — expect PASS today
   (backend currently contains no forbidden language; this is a regression guard, not a fix for an
   existing violation).
4. Commit: `test(backend): add certification-language guardrail parity with root spec`

## Phase 1: Backend — accreditor identity (accounts + signing keys)

> **Exit Criteria:** `POST /accreditors` issues a raw API key once, persists only its hash, and is
> intentionally unauthenticated (mirrors `POST /accounts`).
> `POST /accreditors/:id/signing-keys` registers an Ed25519 public key scoped to that accreditor
> and **requires** a valid `Authorization: Bearer <accreditor api key>` matching the `:accreditorId`
> route param (`AccreditorApiKeyGuard` + tenant-isolation check — 401 without a valid key, 403 for
> a mismatched accreditor). `DELETE /accreditors/:id/signing-keys/:keyId` revokes under the same
> auth requirement, with the same account-vs-nonexistent-indistinguishable discipline as
> `SigningKeysService.revoke`. `cd backend && npm test` and `npm run test:integration` pass.

### Task 1.1: `Accreditor` entity + `AccreditorsService`
**Files:** Create `backend/src/accreditation/entities/accreditor.entity.ts`,
`backend/src/accreditation/accreditors.service.ts`, `accreditors.service.spec.ts`,
`backend/src/accreditation/accreditors.controller.ts`,
`backend/src/accreditation/accreditation.module.ts`; **modify**
`backend/src/app.module.ts` (add `Accreditor` to the root `TypeOrmModule.forRootAsync`
`entities: [...]` array and `AccreditationModule` to `AppModule`'s `imports: [...]`, the same
two-array registration every existing module — `accounts.module.ts`, `signing-keys.module.ts`,
`submissions.module.ts` — already follows).
- Mirror `Account` entity and `AccountsService.register` exactly (raw key returned once, SHA-256
  hash persisted, `ConflictException` on duplicate name via the same `UNIQUE_VIOLATION` catch).
- `POST /accreditors` itself carries no `@UseGuards(...)` — registration is intentionally
  unauthenticated, mirroring `AccountsController`'s `POST /accounts` exactly. (Task 1.2 adds the
  guard for the signing-key sub-routes only, not this one.)
- **Fresh-review (pass 2) ADVISORY fix, addressed here:** the original draft never assigned the
  `app.module.ts` entity/module registration to any task — without it, `@InjectRepository(...)`
  calls anywhere in this feature (including Task 1.2's guard) cannot resolve and no new controller
  is reachable at all.
- Test: registering twice with the same name conflicts; a fresh registration returns a raw key
  that is never findable verbatim in the persisted row.
- Commit: `feat(backend): add Accreditor identity (mirrors AccountsService)`

### Task 1.2: `AccreditorSigningKey` entity + `AccreditorSigningKeysService` + `AccreditorApiKeyGuard`
**Files:** Create `backend/src/accreditation/entities/accreditor-signing-key.entity.ts`,
`backend/src/accreditation/accreditor-signing-keys.service.ts`,
`accreditor-signing-keys.service.spec.ts`,
`backend/src/accreditation/auth/accreditor-api-key.guard.ts`,
`backend/src/accreditation/auth/accreditor-api-key.guard.spec.ts`; wire into
`accreditors.controller.ts`.

**Fresh-review BLOCKING fix, addressed here:** the original draft of this task mirrored
`SigningKeysService`/`SigningKeysController` but never created an authentication guard for the new
`Accreditor` identity. `ApiKeyGuard` (`backend/src/auth/api-key.guard.ts:5,22`) is hardcoded to
`@InjectRepository(Account)` and cannot authenticate against a separate `accreditors` table.
Without a dedicated guard, `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` would be
unauthenticated — anyone could register their own public key against any victim `accreditorId`
with no proof of ownership, then sign an accreditation with it; `AccreditationsService.create`'s
account-binding check (Durable Decision 3 / Task 2.1) would trivially pass because the attacker
created that exact binding at registration time.

- **Step 1 — `AccreditorSigningKey` entity + `AccreditorSigningKeysService`:** mirror
  `SigningKeysService.register`/`.revoke` exactly, including the single scoped
  `WHERE keyId AND accreditorId` update for `.revoke`.
  - Test: revoking a key that belongs to a different `accreditorId` returns the same `affected: 0`
    result as revoking a nonexistent `keyId` (the indistinguishability property, tested directly).
- **Step 2 — `AccreditorApiKeyGuard`:** create
  `backend/src/accreditation/auth/accreditor-api-key.guard.ts`, byte-for-byte structurally
  identical to `backend/src/auth/api-key.guard.ts` (hash the bearer token with SHA-256, look it up
  via `@InjectRepository(Accreditor) private readonly accreditorsRepo: Repository<Accreditor>`
  against `accreditors.api_key_hash`, attach the resolved row to `request.accreditor`) — but never
  reuse or extend `ApiKeyGuard` itself, and never inject the `Account` repository.
  - Test (`accreditor-api-key.guard.spec.ts`, mirrors `api-key.guard.spec.ts` structure exactly):
    missing header → `UnauthorizedException`, repository never queried; header present but hash
    matches no accreditor → `UnauthorizedException`; matching hash → `canActivate` resolves `true`
    and `request.accreditor` is set to the resolved row.
- **Step 3 — wire into `accreditors.controller.ts`:** apply `@UseGuards(AccreditorApiKeyGuard)` at
  the **method level** (not class level, since `POST /accreditors` registration lives in the same
  controller file and must stay unauthenticated) to the signing-key create (`POST
  /accreditors/:id/signing-keys`) and revoke (`DELETE /accreditors/:id/signing-keys/:keyId`)
  handlers only. Inside each handler, re-check `req.accreditor?.id !== accreditorId` and throw
  `ForbiddenException` before calling `AccreditorSigningKeysService` — the exact same
  tenant-isolation check `SigningKeysController` applies at
  `backend/src/signing-keys/signing-keys.controller.ts:36,50`.
  - Test (e2e-style controller test or covered by Task 2's integration suite): a request with no
    `Authorization` header returns 401; a request authenticated as accreditor A targeting
    `:accreditorId` B returns 403; a correctly-authenticated matching request reaches the service.
- Commit: `feat(backend): add AccreditorSigningKeysService + AccreditorApiKeyGuard (mirrors SigningKeysService/ApiKeyGuard)`

### Task 1.3: Migration — `accreditors`, `accreditor_signing_keys` tables
**Files:** Create `backend/src/migrations/<timestamp>-AddAccreditorTables.ts`; wire into every
integration/e2e test file's `migrations: [...]` array alongside the existing entries (same
mechanical step as evidence-package Task 2.2); **modify** `backend/src/app.module.ts` to add
`AccreditorSigningKey` to the root `entities: [...]` array (Task 1.1 already added `Accreditor`
and `AccreditationModule` itself — this task only adds the second entity introduced in Task 1.2).
- Generate via `npm run migration:generate`, verify against a local Postgres, run
  `npm run test:integration`.
- Commit: `feat(backend): add accreditors + accreditor_signing_keys migration`

## Phase 2: Backend — accreditation write + read surfaces

> **Exit Criteria:** `POST /submissions/:id/accreditations` accepts a signed accreditation record,
> rejects on every case in the Edge-case catalog above, is throttled by `ThrottlerGuard` the same
> way `POST /submissions` is (429 after `SUBMIT_RATE_LIMIT_PER_MIN` requests/min from one IP, no
> row written on the 429), and persists on success. `GET /accreditations/:id` /
> `GET /submissions/:id/accreditations` return a field-whitelisted record respecting private-repo
> visibility. `cd backend && npm run test:integration` passes.

### Task 2.1: `AccreditationsService.create` (canonical payload + account-bound signature verify)
**Files:** Create `backend/src/accreditation/canonical-accreditation-payload.ts`,
`.../canonical-accreditation-payload.spec.ts`, `.../accreditations.service.ts`,
`.../accreditations.service.spec.ts`, `.../entities/accreditation.entity.ts`, DTOs,
`backend/src/accreditation/accreditation.controller.ts` (the `POST
/submissions/:id/accreditations` handler, calling `AccreditationsService.create` — this is the
first task to create this controller file; Task 2.3 later adds the two `GET` routes to it, and
Task 2.4 later modifies this same `POST` handler to add `@UseGuards(ThrottlerGuard)`); **modify**
`backend/src/accreditation/accreditation.module.ts` to register the controller and
`Accreditation` entity, and `backend/src/app.module.ts`'s root `entities: [...]` array to add
`Accreditation`.
- **Fresh-review (pass 2) ADVISORY fix, addressed here:** the original draft left `POST
  /submissions/:id/accreditations` without an owning task — Task 2.3 referenced "wiring into"
  `accreditation.controller.ts` and Task 2.4 referenced "modifying" it before any task explicitly
  created the file or its `POST` handler. This task now owns that creation.
- `buildAccreditationCanonicalPayload({ submissionId, profileId, profileVersion, verdict,
  breakdown, issuedAt })` — fixed field order, golden-string regression test (mirrors
  `canonical-payload.spec.ts`'s style).
- `AccreditationsService.create(dto)`: looks up the referenced submission (rejects if missing or
  `checks: null`), looks up the accreditor signing key by `keyId`, **rejects unless
  `signingKey.accreditorId === dto.accreditorId`** (Durable Decision 3 — tested as a first-class
  golden-path requirement, not a follow-up), rejects if revoked, rebuilds the canonical payload
  server-side and verifies the Ed25519 signature, persists only on success.
- Tests cover every row of the Edge-case catalog relevant to this task (accreditor-mismatch,
  revoked key, missing submission, evidence-less submission, tamper-evidence on `breakdown`).
- Commit: `feat(backend): add AccreditationsService with accreditor-bound signature verification`

### Task 2.2: Migration — `accreditations` table
**Files:** Create `backend/src/migrations/<timestamp>-AddAccreditations.ts`; wire into every
schema-consuming test file, same mechanical pattern as Task 1.3.
- Commit: `feat(backend): add accreditations table migration`

### Task 2.3: `AccreditationEvidenceService` + read routes
**Files:** Create `backend/src/accreditation/accreditation-evidence.service.ts`,
`.../accreditation-evidence.service.spec.ts`; wire `GET /accreditations/:id` and
`GET /submissions/:id/accreditations` into `accreditation.controller.ts`.
- Mirrors `SubmissionEvidenceService` exactly: `isUUID` pre-check (never queries the DB for a
  malformed id — asserted via mock call-count), private-repo visibility check via the referenced
  submission's repo, explicit field whitelist (never `{ ...entity }`).
- Commit: `feat(backend): add AccreditationEvidenceService + read routes`

### Task 2.4: Throttle `POST /submissions/:id/accreditations`
**Files:** Modify `backend/src/accreditation/accreditation.controller.ts`; create
`backend/test/e2e/accreditations-rate-limit.e2e-spec.ts`.
- **Fresh-review ADVISORY fix, addressed here:** `POST /submissions` is this codebase's only
  existing `ThrottlerGuard`-guarded write endpoint
  (`backend/src/submissions/submissions.controller.ts:35`), backed by
  `submissions-rate-limit.e2e-spec.ts`. The two new public write endpoints needed a deliberate
  throttling decision instead of a silent "not applicable": `POST /accreditors` stays unthrottled
  (mirrors `POST /accounts`'s existing unthrottled posture — see design doc's "Throttling Posture
  For New Endpoints"); `POST /submissions/:id/accreditations` gets throttled here, because it
  shares `POST /submissions`'s risk shape (unauthenticated-by-header, repeated, IP-originated
  writes into a growing table referencing arbitrary existing ids).
- Apply `@UseGuards(ThrottlerGuard)` to the `POST /submissions/:id/accreditations` handler,
  reusing the same app-wide default throttler `POST /submissions` already uses
  (`backend/src/app.module.ts`'s single `ThrottlerModule.forRootAsync` bucket, configured via the
  existing `SUBMIT_RATE_LIMIT_PER_MIN` env var, tracked per-IP) — no new env var, no new
  `ThrottlerModule` registration.
- Test (`accreditations-rate-limit.e2e-spec.ts`, mirrors `submissions-rate-limit.e2e-spec.ts`
  structure exactly): after `SUBMIT_RATE_LIMIT_PER_MIN` requests from one IP, the next
  `POST /submissions/:id/accreditations` returns 429; the `accreditations` row count is unchanged
  by the 429 request itself.
- Commit: `feat(backend): throttle POST /submissions/:id/accreditations (mirrors POST /submissions)`

## Phase 3: `accreditor/` package — pure profile evaluator

> **Exit Criteria:** `evaluateProfile(evidence, nistOwaspBaselineV1)` passes every case in the
> Edge-case catalog's evaluator rows, entirely offline, zero I/O. `cd accreditor && npm test`
> passes.

### Task 3.1: `evaluateProfile` + `nist-owasp-baseline-v1` profile
**Files:** Create `accreditor/package.json`, `accreditor/src/profiles/nist-owasp-baseline-v1.ts`,
`accreditor/src/evaluate.ts`, `accreditor/src/evaluate.spec.ts`.
- Profile: pure data — NIST functions to cover (`Govern`, `Map`, `Measure`, `Manage`), and "at-risk
  OWASP id" evaluation logic operating on `evidence.checks[]` + `evidence.frameworkMapping` (both
  already returned by `GET /submissions/:id/evidence`, no new shape invented).
- Tests: golden-path PASS; each independent FAIL condition (uncovered function, at-risk id);
  sensitivity property (single check flip flips verdict); throws a structured error for
  `checks: null`; breakdown lists satisfying/unsatisfying check ids per requirement.
- Commit: `feat(accreditor): add evaluateProfile + nist-owasp-baseline-v1 profile`

## Phase 4: `accreditor/` CLI — keygen, evaluate, verify-accreditation

> **Exit Criteria:** `accreditor keygen`, `accreditor evaluate <submission-id> [--submit]`,
> `accreditor verify-accreditation <id>` all work end-to-end against a real running backend, with
> every malformed-response guard from `verify-package`'s five-remediation-cycle checklist applied
> from the start. `cd accreditor && npm test` passes.

### Task 4.1: `accreditor keys.ts` + `keygen` subcommand
**Files:** Create `accreditor/src/keys.ts`, `.../keys.spec.ts`.
- Mirrors `src/keys.ts` exactly: `~/.harnesslens-accreditor/signing-key.json`, 0600 file / 0700
  dir, never overwrites without `--force`, never returns private key bytes.
- Commit: `feat(accreditor): add keygen (mirrors harnesslens CLI's keys.ts)`

### Task 4.2: `evaluate` + `verify-accreditation` subcommands
**Files:** Create `accreditor/src/cli.ts`, `.../cli.spec.ts`,
`accreditor/src/canonical-accreditation-payload.ts` (client-side mirror of the backend's, golden
strings shared verbatim between the two specs, same cross-package parity discipline as the
evidence-package plan's Provable Property 2).
- `evaluate`: fetch evidence → `evaluateProfile` → print PASS/FAIL + breakdown → optional
  `--submit --accreditor-key-id <uuid>`: sign + `POST /submissions/:id/accreditations`.
- `verify-accreditation`: fetch record → rebuild canonical payload → verify signature locally →
  print `signature VALID`/`INVALID -- <reason>`, exit 0/1.
- Every guard from `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md`
  applied directly (try/catch around fetch/`res.json()`, null-body guard, `Array.isArray()` guard,
  malformed-`publicKey` guard) — tested as first-class cases, not discovered via remediation.
- Commit: `feat(accreditor): add evaluate + verify-accreditation CLI commands`

## Phase 5: `accreditor/`'s own guardrail + disclaimers

> **Exit Criteria:** `accreditor/src/no-leaked-certification-claims.spec.ts` passes; every
> user-facing surface in `accreditor/` (README, CLI help text) contains the required
> non-official-status disclaimer, asserted by the spec, not just prose convention.

### Task 5.1: The additive guardrail spec
**Files:** Create `accreditor/src/no-leaked-certification-claims.spec.ts`, `accreditor/README.md`.
- Re-runs the root spec's exact forbidden-phrase regex against `src/**`, `backend/src/submissions/**`,
  `backend/src/query/**`, `README.md`, `ARCHITECTURE.md` (relative paths resolved against the repo
  root, since `accreditor/` sits alongside `src/`/`backend/`) — proves no future change to
  `accreditor/` can leak certification language back into `harnesslens`'s guarded surfaces.
- Asserts `accreditor/README.md` and the CLI's `--help` output contain a required disclaimer
  substring (e.g. "reference implementation" and "not an official accrediting body") — a literal
  string-presence test, not just human review.
- Commit: `test(accreditor): add no-leaked-certification-claims guardrail + disclaimer assertions`

## Phase 6: Docs + final cross-package proof

> **Exit Criteria:** `ARCHITECTURE.md`'s Future-direction section reflects this item's status
> (mirrors the existing incremental-status-note convention used for the live-backend and
> evidence-package entries); a real `accreditor evaluate --submit` → `verify-accreditation` round
> trip against a live `backend/` compose stack succeeds.

### Task 6.1: `ARCHITECTURE.md` status update
- Update the "Formal ISO/accreditation-style certification" bullet to describe what shipped,
  following the exact narrative style already used for the two prior roadmap items' status notes
  (what changed, what boundary was preserved, link to this design + plan + any decision records
  written during BUILD).
- Commit: `docs: update ARCHITECTURE.md accreditation roadmap status`

### Task 6.2: `backend/README.md` — accreditation surfaces
- Add an "Accreditation" section mirroring the existing "Evidence endpoint" section's structure and
  tone (field list, visibility model, known limitations if any).
- Commit: `docs(backend): document accreditation endpoints`

### Task 6.3: Manual end-to-end proof
- Bring up `cd backend && docker compose up -d --wait`.
- Register a repo owner account + signing key, submit a signed evidence package with `checks[]`
  (reusing the existing `harnesslens submit --sign` flow).
- Register an accreditor account (`POST /accreditors`, unauthenticated) and, using the raw API key
  it returns as `Authorization: Bearer <key>`, register its signing key
  (`POST /accreditors/:id/signing-keys`, guarded by `AccreditorApiKeyGuard`).
- Run `accreditor evaluate <submission-id> --api-url http://localhost:3000 --submit
  --accreditor-key-id <uuid>` — expect a printed PASS or FAIL breakdown and a created accreditation
  id.
- Run `accreditor verify-accreditation <accreditation-id> --api-url http://localhost:3000` —
  expect `signature VALID`, exit 0.
- This is the step that proves the accreditor's independently-maintained canonical-payload
  implementation genuinely agrees with the backend's, over real HTTP, not just in golden-string
  unit tests.

---

## Phase Autonomy Classification

| Phase | Checkpoint Type | Classification | Reason |
|-------|----------------|----------------|--------|
| Phase 0 | none | AFK | Additive test file only, mirrors an already-proven spec exactly, no functional change. |
| Phase 1 | human_verify | HITL | New identity/signing-key surface — the same class of surface whose *first* implementation (Phase 3 of the live-hosted-backend build) produced two real CRITICAL bugs. Warrants a human security re-check even though this plan mirrors the now-hardened pattern. |
| Phase 2 | human_verify | HITL | The write path that verifies a cryptographic signature and binds it to an identity — highest-risk phase in this plan; directly implements the property whose absence caused the 2026-08-14 CRITICAL bug. |
| Phase 3 | none | AFK | Pure, offline, deterministic logic with no I/O and no security-sensitive surface — plain unit tests fully cover it. |
| Phase 4 | human_verify | HITL | New CLI signing/network surface (accreditor's own key management + submission), same risk class as Phase 5/6 of the evidence-package plan, which needed 5 remediation cycles for malformed-response handling. |
| Phase 5 | none | AFK | Test-file-only addition; low risk, but still worth an automated CI signal, not a human gate. |
| Phase 6 | human_verify | HITL | Docs changes that describe accreditation capability need a human check that the language stays inside the guardrail's intent (not just its regex) before publishing. |

---

## Live Verification Strategy

- **Harness manifest:** extend `backend/test/live/manifest.json` and
  `backend/scripts/run-live-proof.sh` with new named proof scenarios: `accreditation-golden-path`,
  `accreditation-accreditor-mismatch-rejected`, `accreditation-revoked-key-rejected`,
  `accreditation-private-repo-visibility-parity`,
  `accreditor-signing-key-registration-requires-auth`,
  `accreditation-submission-rate-limited`.
- **Setup/reset/seed/health:** reuses the existing `docker compose up -d --wait` /
  `docker compose down -v` / `/health/db` commands already documented in `backend/README.md` — no
  new environment lifecycle needed.
- **First-party boundary:** everything in this plan (backend `accreditation` module, `accreditor/`
  package) is first-party and fully exercised by the live-proof script; no external third-party
  service is involved (the "accreditor" role is simulated by the reference implementation, exactly
  as scoped in Out of Scope).
- **Named proof scenarios (Given/When/Then):**
  - *accreditation-golden-path*: Given a submitted evidence package with `checks[]` covering all
    NIST functions and no at-risk OWASP ids, When an accreditor evaluates and submits a signed
    accreditation, Then `GET /accreditations/:id` returns `verdict: 'pass'` and
    `verify-accreditation` reports `signature VALID`.
  - *accreditation-accreditor-mismatch-rejected*: Given a signature built with accreditor A's key
    but a request body claiming `accreditorId` B, When submitted, Then the backend rejects with
    400 and no row is persisted.
  - *accreditation-revoked-key-rejected*: Given an accreditor key revoked before signing, When
    submitted, Then rejected with 400.
  - *accreditation-private-repo-visibility-parity*: Given a private repo's submission and its
    accreditation, When fetched unauthenticated, Then 404; When fetched as the owning account,
    Then 200.
  - *accreditor-signing-key-registration-requires-auth*: Given no `Authorization` header, When
    `POST /accreditors/:id/signing-keys` is called, Then 401 and no key is persisted; Given a valid
    header for accreditor A, When called against `:accreditorId` B, Then 403 and no key is
    persisted.
  - *accreditation-submission-rate-limited*: Given `SUBMIT_RATE_LIMIT_PER_MIN` requests already
    made to `POST /submissions/:id/accreditations` from one IP within 60s, When one more is sent,
    Then 429 and no additional `accreditations` row is persisted.
- **Stress command:** no dedicated load/stress-profile script — this feature has no load-bearing
  throughput requirement beyond correctness-level rate-limit behavior. `POST /accreditors` is
  deliberately unthrottled (mirrors `POST /accounts`'s existing posture); `POST
  /submissions/:id/accreditations` reuses `POST /submissions`'s existing `ThrottlerGuard` +
  `SUBMIT_RATE_LIMIT_PER_MIN` bucket (Task 2.4), verified by the
  `accreditation-submission-rate-limited` scenario above and by
  `accreditations-rate-limit.e2e-spec.ts` — a correctness/regression check, not a throughput/load
  stress test, matching the depth `submissions-rate-limit.e2e-spec.ts` already uses for the
  endpoint it mirrors.

---

## Acceptance Checks

- `cd backend && npm test && npm run test:integration` — all green, including every new
  `accreditation`/guardrail-parity spec.
- `cd accreditor && npm test` — all green, including `evaluate.spec.ts` and
  `no-leaked-certification-claims.spec.ts`.
- `npx vitest run src/no-certification-claims.spec.ts` (repo root) — still passes unmodified,
  proving zero regression to the existing guardrail.
- Manual: Task 6.3's live round trip (`accreditor evaluate --submit` → `verify-accreditation`)
  succeeds against a real compose stack.
- A repo owner reading `accreditor/README.md` can, without asking a question, understand that this
  is a reference implementation and not an official accreditation.

---

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|------|---|---|-------|------------|
| Accreditor signing-key/account-binding bug (same class as the 2026-08-14 CRITICAL) | 3 | 5 | 15 | Test written as a first-class golden-path requirement in Task 2.1, not discovered later; Phase 2 is HITL with an explicit security re-check. |
| Registration-time gap: an unauthenticated `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` would let an attacker register their own key against a victim `accreditorId`, trivially satisfying Task 2.1's account-binding check with a binding they created themselves (fresh-review BLOCKING finding) | 3 | 5 | 15 | `AccreditorApiKeyGuard` + tenant-isolation check added to Task 1.2 from the first commit, mirroring `ApiKeyGuard`/`SigningKeysController` exactly; fixed here before BUILD starts, not discovered during BUILD. |
| A user or downstream consumer misreads an `accreditor/`-issued PASS as an official/legally-binding certification | 3 | 4 | 12 | Machine-enforced disclaimer (Phase 5's `no-leaked-certification-claims.spec.ts` string-presence assertion) in every user-facing surface, not just prose. |
| Certification language leaks from `accreditor/` back into `src/**`/README/ARCHITECTURE via a future copy-paste or shared snippet | 2 | 5 | 10 | Phase 5's cross-package regression spec re-runs the root guardrail's own regex against those surfaces from `accreditor/`'s own test suite. |
| Malformed/adversarial server responses crash `accreditor verify-accreditation` or produce a false "valid" | 3 | 4 | 12 | Every guard from the `verify-package` five-remediation-cycle checklist applied from Task 4.2's first commit, not discovered incrementally. |
| `backend/src/**` guardrail gap (pre-existing, found during this RFC) goes unnoticed while new backend code is added | 2 | 3 | 6 | Phase 0 closes it before any accreditation code lands, sequenced first in the Phase Dependency Map. |
| Profile criteria (coverage-completeness) turn out too lenient/strict once tested against real evidence | 2 | 2 | 4 | v1 explicitly scoped as the simplest defensible criterion; profile is versioned so a stricter `v2` can ship later without invalidating `v1` records. |
| An IP floods `POST /submissions/:id/accreditations` with valid-key-signed requests, writing unbounded `accreditations` rows against arbitrary existing submissions (fresh-review ADVISORY finding) | 2 | 3 | 6 | Task 2.4 applies the same `ThrottlerGuard` + `SUBMIT_RATE_LIMIT_PER_MIN` bucket `POST /submissions` already uses; `POST /accreditors` is deliberately left unthrottled, matching this codebase's existing `POST /accounts` precedent, not a new gap. |

---

## Findings

- A genuine, pre-existing gap was found while grounding this RFC: `no-certification-claims.spec.ts`
  only walks repo-root `src/**`, `README.md`, `ARCHITECTURE.md` — `backend/src/**` has no
  equivalent guardrail today, independent of this plan's own new work. Phase 0 closes it.
- The evidence-package work's `checks[]` field is a hard prerequisite for any coverage-completeness
  accreditation criterion — before it shipped, only dimension-level percentages were available on a
  submission, which cannot express "this specific NIST function/OWASP id has zero addressed
  evidence."
- A fresh independent review pass (post-first-draft, codebase-only, no access to prior planning
  reasoning) found that the first draft of this plan's Task 1.2 omitted an authentication guard for
  the new accreditor identity entirely — `ApiKeyGuard` is hardcoded to `Account` and cannot be
  reused. See "Fresh Review Resolution" near the top of this document for the full finding and fix;
  the same pass also caught a self-contradicting package name and an unexamined throttling
  asymmetry, both fixed in place.
