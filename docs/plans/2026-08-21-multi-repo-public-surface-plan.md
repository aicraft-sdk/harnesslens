# Org Rollup Endpoint (`GET /orgs/:org/rollup`) — Execution Plan

> **For Claude:** REQUIRED: Follow this plan phase-by-phase using TDD once approved for BUILD.
> **Design:** See `docs/plans/2026-08-21-multi-repo-public-surface-design.md` for the full design
> (SQL aggregation shape, response contract, empty-org-state contract, testing strategy). This
> plan turns that design's decisions into ordered, buildable phases. It does not re-litigate any
> settled direction — in particular, "does `src/multi-repo.ts` change" (no), "v1 scope"
> (per-org), "`harnesslens multi --submit`" (deferred, separate work item), and "accreditation
> status field" (deferred) are closed decisions carried over from the approved decision RFC
> below, not open questions for BUILD to revisit.
>
> **History:** This file was originally a decision RFC only (see `git log` for its prior
> content). The user explicitly approved its recommended direction as-is; this revision keeps the
> RFC's Human Layer content (Motivation, Recommended Direction, Rejected Alternatives, security
> mapping, Risks) and adds the full Execution Contract Layer (phased TDD task breakdown) below.

**Goal:** Add one new backend read endpoint, `GET /orgs/:org/rollup`, that aggregates an org's
already-submitted, currently-visible-to-the-caller repos in Postgres into a
`MultiRepoRollup`-shaped rollup (`repoCount`, `averageScorePercent`, `averageLevelIndex`,
`levelCounts`) — extending `QueryService`'s existing `DISTINCT ON` latest-per-repo pattern into
this backend's first `GROUP BY`/`AVG`/`COUNT` aggregate endpoint. `src/multi-repo.ts` and
`runMultiRepoAudit` are not modified.

**Architecture:** A new, structurally separate `backend/src/orgs/` module (`OrgRollupService`,
`OrgsController`, `OrgsModule`) reusing the already-existing `Account`/`Repo`/`Submission`
entities (no migration) and the existing `OptionalApiKeyGuard` + indistinguishable-404 visibility
pattern. See the design doc's "Architecture" section for the exact two-query SQL design.

**Tech Stack:** No new dependencies — reuses `backend/`'s existing NestJS 11 + TypeORM 0.3 +
PostgreSQL stack. `QueryService.listPublicLatest()` establishes the precedent of a raw
`Repository.query()` call in this codebase, but its call takes no bound parameters —
`OrgRollupService`'s parameterized `$1`/`$2`-style binding is standard TypeORM/pg API with no
existing call site in this codebase to point to as already-exercised precedent. Low risk (this is
ordinary, well-documented `pg` behavior), but call it what it is: a new pattern for this codebase,
not a reuse of an already-proven one.

**Prerequisites:** `backend/`'s live-hosted-backend build (Phases 0-4,
`docs/plans/2026-08-13-live-hosted-backend-execution-plan.md`) is merged and live. Local dev
requires `cd backend && docker compose up -d --wait`.

**Durable Decisions (carried over from the approved RFC, plus this plan's own execution-time
resolutions):**
1. **`src/multi-repo.ts` / `runMultiRepoAudit` get zero functional changes.** `src/multi-repo.spec.ts`
   (the sibling *test* file) gets one additive golden-value test in Phase 0 — this is a test-only
   change and does not touch `src/multi-repo.ts` itself, so it does not violate this decision.
2. **The new public surface is `GET /orgs/:org/rollup`, a new backend read endpoint** — not a CLI
   report format, not a dynamic `leaderboard/`.
3. **The rollup arithmetic is duplicated, not imported.** `OrgRollupService` reimplements
   `computeRollup`'s rounding formula (`Math.round(x * 100) / 100`) and its
   initialize-then-increment `levelCounts` behavior in Postgres SQL + TypeScript, verified for
   parity by a golden-file test (Phase 0), same convention as `canonical-payload.ts`
   (CLI) / `canonical-payload.ts` (backend).
4. **The new endpoint composes from, never reinvents, the existing two-tier visibility model**
   (public/private repo visibility + `OptionalApiKeyGuard`).
5. **v1 is scoped per-org**, not a global cross-org rollup. **User-approved, final.**
6. **`harnesslens multi --submit` CLI bootstrap is out of scope for this plan** — a separate,
   later work item. **User-approved, final; not touched by any phase below.**
7. **The rollup response has no accreditation status field.** **User-approved, final.**
8. **Empty-org-state contract: 404-uniform.** `GET /orgs/:org/rollup` returns 404 whenever the
   caller-visible rollup has `repoCount === 0` (unknown org, org with zero repos, or org with only
   private repos the caller doesn't own — all three indistinguishable), 200 with the full body
   otherwise. See design doc's dedicated section for the full rationale. Resolved here, not left
   open.
9. **New `OrgsController`, not an addition to `QueryController`.** `/orgs/...` is a structurally
   different route prefix; `QueryController` stays `@Controller('repos')`-scoped, unchanged.
10. **`OrgRollupService` is a new sibling service**, not a new method on `QueryService` — avoids
    adding a third constructor dependency (`accountsRepo`) to a service already directly
    `new`'d at 8+ existing test call sites.
11. **Two sequential raw SQL queries per request (totals, level counts), not one combined query.**
    A single combined query was considered and rejected for v1 readability; the resulting
    two-query non-atomicity is an accepted, documented, low-severity risk (see Risks table) — not
    a silently-introduced one.

---

## Motivation / Current State

`ARCHITECTURE.md`'s "Future direction" section names this item verbatim: "How this relates to the
existing `runMultiRepoAudit` rollup, which already aggregates fleet-wide scores but has no
public/external-facing surface today." The approved RFC (this file's own prior content, still
below in condensed form) established that `backend/` already supplies the "public/
external-facing" half completely; the only missing piece was a query that aggregates across more
than one repo at a time. This plan builds exactly that piece.

## Recommended Direction (from the approved RFC)

**`GET /orgs/:org/rollup`, computing the `MultiRepoRollup`-shaped aggregate over that org's
already-submitted, currently-visible-to-the-caller `submissions` rows** — reusing the existing
`OptionalApiKeyGuard` + indistinguishable-404 visibility pattern so private repos are excluded for
unauthenticated/non-owning callers exactly as they already are on every other Query API endpoint.
Rationale in full: `docs/plans/2026-08-21-multi-repo-public-surface-design.md`'s "Purpose" and
"Architecture" sections, and the git history of this file for the original RFC's complete
comparison.

## Rejected Alternatives (from the approved RFC, unchanged)

- **B — CLI-only report format** (`harnesslens multi --html`/`--md`). Rejected: does not close
  the "no public/external-facing surface" gap — output stays a one-shot, self-hosted artifact.
- **C — Make the static `leaderboard/` dynamic/backend-driven.** Rejected outright: collapses two
  deliberately different, already-shipped trust models; not what this roadmap item asks for.
- **D — Literally expose `runMultiRepoAudit` as a server-side capability.** Rejected as
  structurally unworkable: the backend has no filesystem access to third-party repos.

## Does This Touch `multi-repo.ts`? No — zero functional change (from the approved RFC)

`runMultiRepoAudit`'s own rollup math, `Promise.allSettled`-based failure isolation, and
determinism guarantee are all preserved exactly as-is. The relationship is conceptual parity
(same field names, same mental model), never code sharing or a runtime dependency — the two
features intentionally keep running on different, separately-owned data sources (local filesystem
scan vs. durable backend submissions).

## Security / Trust-Boundary Mapping (from the approved RFC, unchanged)

| Existing precedent | New endpoint's equivalent |
|---|---|
| `OptionalApiKeyGuard` + indistinguishable 404 on `GET /repos/:org/:repo` and `.../history` | Same guard reused unchanged; unknown org, zero-repo org, and private-only-non-owned org all resolve to an identical 404 (see design doc's Empty-Org-State Contract) |
| `QueryService.getPrivateHistory` always joins through and filters by `repo.accountId` | `OrgRollupService`'s SQL always includes `r.account_id = $2` (or the visibility-public branch); never a conditional path that could omit it |
| Two-independent-layers pattern (guard-level check + DB-level filter) established across Phases 3-4 of the live-backend build | Controller-level `req.account?.orgName === org` check (layer a) + SQL-level `r.account_id = $2` predicate (layer b), never relying on either alone |
| `no-certification-claims.spec.ts` forbids certification-style language in `backend/src/**` (excluding `accreditation/**`) | New `backend/src/orgs/**` files and the new `backend/README.md` section are automatically in scope of the existing spec (confirmed: it now walks all of `backend/src/**`) — no new guardrail spec needed, just run `cd backend && npm test` as usual |

---

## Codebase Reality Check

- **Verified files / surfaces inspected this session:** `backend/src/query/query.controller.ts`,
  `backend/src/query/query.service.ts`, `backend/src/query/query.module.ts`,
  `backend/src/accounts/entities/account.entity.ts`, `backend/src/repos/entities/repo.entity.ts`,
  `backend/src/repos/repos.service.ts`, `backend/src/submissions/entities/submission.entity.ts`,
  `backend/src/submissions/dto/create-submission.dto.ts`,
  `backend/src/auth/optional-api-key.guard.ts`, `backend/src/app.module.ts`,
  `backend/src/no-certification-claims.spec.ts`,
  `backend/test/integration/query.service.int-spec.ts`,
  `backend/test/e2e/query-public-list.e2e-spec.ts`, `backend/test/e2e/query-private.e2e-spec.ts`,
  `backend/README.md`, `src/multi-repo.ts`, `src/multi-repo.spec.ts`, `src/level-requirements.ts`
  (`LEVEL_NAMES`), `ARCHITECTURE.md` ("Future direction" section, items 1-3), `git log`
  (confirmed the formal-certification work is merged to `main`, contradicting a stale project
  memory note — see Assumption Ledger).
- **Golden numbers captured by direct execution** (`node -e "import('./dist/multi-repo.js')..."`
  against this repo's own committed `test/fixtures/level-0` and `test/fixtures/level-4`, `dist/`
  confirmed current against a clean `git status`): `level-0` → `score.percent: 15`,
  `level: { index: 0, name: 'Unharnessed' }`; `level-4` → `score.percent: 95`,
  `level: { index: 4, name: 'Self-correcting' }`; combined rollup → `repoCount: 2,
  averageScorePercent: 55, averageLevelIndex: 2, levelCounts: { Unharnessed: 1, Documented: 0,
  Guided: 0, Sensing: 0, 'Self-correcting': 1 }`. These are the literal values Phase 0's parity
  test asserts on both sides.
- **Existing patterns / constraints confirmed:**
  - `accounts.orgName` unique, `repos.repoId` unique and always `"org/repo"`-shaped, `repos`
    always has exactly one owning account via `accountId` — an org-scoped rollup is a clean join,
    no schema change.
  - `QueryService.listPublicLatest()`'s `DISTINCT ON (s.repo_id) ... ORDER BY s.repo_id,
    s.scanned_at DESC, s.submitted_at DESC` is the exact latest-per-repo pattern this plan reuses
    verbatim inside a `WITH latest AS (...)` CTE.
  - `CreateSubmissionDto`'s `LevelDto` does **not** restrict `level.name` to a closed enum — an
    unrecognized level name is a real possible state (see design doc). The level-count query uses
    a real `GROUP BY level->>'name'`, not a hardcoded 5-name `FILTER` list.
  - `pg`/TypeORM returns `numeric` and `bigint` columns as strings unless explicitly cast
    (`::int` in SQL, or `Number(...)` in JS) — an already-established gotcha in this codebase;
    `OrgRollupService` must apply `Number(...)` to every `avgScore`/`avgLevelIndex`/`count` value
    it reads back, exactly like `query.service.ts` already does for `submission.score`.
  - `backend/src/no-certification-claims.spec.ts` now covers all of `backend/src/**` (excluding
    `accreditation/**`) and `backend/README.md` — confirmed by direct read, contradicting an
    older project-memory note that predates the formal-certification merge.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|---|---|---|---|
| `backend/`'s Query API has zero aggregate/`GROUP BY` endpoints today | New `GET /orgs/:org/rollup` | First aggregate endpoint in `backend/` — no existing precedent for the response shape itself | Response shape modeled explicitly on `MultiRepoRollup`'s field names; design doc documents the one deliberate field drop (`failedCount`) |
| `runMultiRepoAudit`/`computeRollup` is the only place this arithmetic exists today, computed over local fs scans | A structurally separate `OrgRollupService` computation, computed over Postgres rows | Two independent implementations of "the same idea" can silently drift (rounding, level-count key handling) | Golden-file parity test (Phase 0, Task 0.1/0.3) using literal captured numbers, asserted identically on both sides |
| `CreateSubmissionDto` allows any string `level.name` | New level-count `GROUP BY` must handle an unrecognized name gracefully | A naive hardcoded 5-name `FILTER` list would silently drop/misclassify an out-of-set submission | Real `GROUP BY level->>'name'`, no hardcoded name list in SQL; TS-side initializes the known 5 to 0 then overlays actual query results, exactly mirroring `computeRollup`'s own resilience |
| No route groups repos by `org` alone (only `:org/:repo` pairs) today | New `:org`-only route segment | `/orgs/:org` is a route prefix that doesn't exist anywhere in `backend/` yet | New `OrgsController` (Durable Decision 9) — decided here, not deferred further |

## Assumption Ledger

- **Proven by code:** `accounts.orgName`/`repos.repoId` provide a ready-made org-grouping key;
  `OptionalApiKeyGuard` + indistinguishable-404 is already used identically across three
  endpoints; `backend/src/no-certification-claims.spec.ts` currently covers all of
  `backend/src/**` except `accreditation/**`; `CreateSubmissionDto`'s `level.name` has no enum
  restriction.
- **Inferred:** an org with a registered `accounts` row but zero repos (a real, reachable state —
  explicit `POST /accounts` registration doesn't require ever submitting) should 404 under the
  same "nothing visible to show" rule as an unknown org, for consistency and to avoid a second
  existence-check code path.
- **Needs user confirmation:** none remaining — the RFC's own two flagged "needs user
  confirmation" items (per-org v1 scope; CLI `--submit` bootstrap timing) were both explicitly
  resolved by the user's approval in this planning round (see Durable Decisions 5-6).
- **Retracted from prior project memory:** `.craftflow/state/project/patterns.md`'s note
  "backend's no-certification-claims.spec.ts only scans CLI src/ + root README.md/ARCHITECTURE.md
  -- it does NOT scan backend/ at all" is now stale — confirmed via direct read that the merged
  formal-certification work extended it to cover all of `backend/src/**`
  (excluding `accreditation/**`) and `backend/README.md`. See this plan's `MEMORY_NOTES`
  retraction.

---

## Critical-Path Verification Design

`VERIFICATION_RIGOR=critical_path` applies — this endpoint extends the private-repo visibility
surface (the same risk class the original live-backend build's Phase 4 treated as its
highest-scored risk, and the RFC's own Risks table names as this plan's top risk: "a new
aggregate endpoint that mishandles the private/public filter leaks a private repo's score into
another account's or the public's rollup average").

### Behavior contract
- `OrgRollupService.getRollup(org, requestingAccountId)` — always returns a full `OrgRollup`
  object, never `null`, never throws for an unknown org (returns the zero-repo shape). Only
  includes a private repo's latest submission in the aggregate when `requestingAccountId` is
  non-null AND matches that repo's `repo.accountId` — enforced at the SQL layer
  (`r.account_id = $2`), never by a conditional branch in application code that could be skipped.
  Only ever aggregates each repo's **latest** submission (by the same tie-break
  `listPublicLatest` uses), never historical rows.
- `OrgsController.getRollup(org, req)` — computes `requestingAccountId` from
  `req.account?.orgName === org` (never trusts a client-supplied account id in any form); throws
  argument-less `NotFoundException()` iff the resolved rollup's `repoCount === 0`; returns the
  full body otherwise.
- Both are pure with respect to the database — no write path exists anywhere in this feature.

### Edge-case catalog
| Case | Expected behavior | Covered by |
|------|--------------------|------------|
| Org has 2 public repos, 1 submission each | `repoCount: 2`, correct averages/levelCounts | Task 0.2 |
| Same repo has 3 submissions at different `scannedAt` | Only the latest counted once | Task 0.2 |
| Org has 1 public + 1 private repo, unauthenticated caller | Rollup includes only the public repo | Task 0.2, Task 1.2 |
| Org has 1 public + 1 private repo, authenticated as the owning account | Rollup includes both | Task 2.1, Task 2.2 |
| Org has 1 public + 1 private repo, authenticated as a **different** account | Rollup includes only the public repo (same as unauthenticated) | Task 2.2 |
| Unknown org (no `accounts` row for that `org_name`) | 404 | Task 1.2 |
| Org registered via `POST /accounts` but has zero repos | 404 | Task 1.2 |
| Org has only private repos, caller doesn't own it | 404, indistinguishable from unknown org (same response shape/status) | Task 1.2, Task 2.2 |
| A submission's `level.name` is an unrecognized string (not one of the 5 known names) | Counted correctly under its own key in `levelCounts`, never dropped or crashed on | Task 0.2 |
| Org with zero submissions at all across all its repos (repos exist, e.g. via direct DB seed in a test, no submission rows) | `repoCount: 0` for that repo (excluded — `DISTINCT ON` over zero rows yields nothing) | Task 0.2 |
| Two repos average to a non-integer `averageLevelIndex`/`averageScorePercent` | Rounded to 2 decimal places, matching `computeRollup`'s own `Math.round(x*100)/100` | Task 0.2, Task 0.3 |
| `:org` route param contains characters that would be unsafe if string-interpolated (e.g. `'; DROP TABLE--`) | No SQL injection — always bound as `$1`, never concatenated; treated as simply "no matching org", 404 | Task 1.2 |
| Same literal score/level inputs as `src/multi-repo.spec.ts`'s new golden test | Byte-identical `repoCount`/`averageScorePercent`/`averageLevelIndex`/`levelCounts` (the 4 shared fields) | Task 0.3 |

### Provable properties
1. `OrgRollupService.getRollup` never includes a private repo's submission unless
   `requestingAccountId` is non-null and equals that repo's `accountId` — the exact property this
   codebase's Phase 4 (2026-08-14) tenant-isolation work proved with adversarial testing; proved
   here at the SQL-predicate level directly (Task 2.1's tests construct two accounts with private
   repos and assert cross-account exclusion).
2. The golden-file parity test (Task 0.3) proves `OrgRollupService`'s 4 shared fields are
   byte-identical to `src/multi-repo.spec.ts`'s new golden test for the same logical input.
3. `OrgsController.getRollup` never returns a 200 body with `repoCount === 0` — every zero-repo
   result is a 404 (Task 1.2, asserted directly against the controller's branch, not just
   end-to-end).
4. Rounding is idempotent and matches `computeRollup`'s formula exactly for at least one
   non-integer case (Task 0.2/0.3).

### Purity boundary map
| Function | Purity | Notes |
|----------|--------|-------|
| `round2` | Pure | Duplicated from `computeRollup`'s formula. |
| `buildLevelCounts` (TS-side merge of known names + query rows) | Pure | Takes query-result rows as plain data in, returns a plain object. |
| `OrgRollupService.getRollup` | Impure (2 sequential reads via `submissionsRepo.query(...)`) | No writes anywhere in this feature. |
| `OrgsController.getRollup` | Impure (calls the service; the `orgName === org` check itself is pure) | Thin orchestration only. |

### Verification strategy
- **Unit-adjacent (pure helpers):** `round2`/`buildLevelCounts`-equivalent logic is exercised
  directly inside `org-rollup.service.spec.ts` if factored into standalone functions, or covered
  inline by the integration spec if not — see Task 0.2.
- **Integration (real Postgres, ephemeral Testcontainers):**
  `backend/test/integration/org-rollup.service.int-spec.ts` — the primary correctness coverage
  for the SQL/jsonb aggregation itself (Task 0.2), run via `cd backend && npm run
  test:integration`.
- **e2e (full Nest app + Testcontainers + supertest):**
  `backend/test/e2e/orgs-rollup.e2e-spec.ts` — guard wiring, empty-org-state 404 contract,
  public/private visibility over real HTTP (Tasks 1.2, 2.2).
- **Golden-file parity (cross-package):** `src/multi-repo.spec.ts`'s new test (Task 0.1) +
  `org-rollup.service.int-spec.ts`'s matching test (Task 0.3).
- **Regression guardrail:** `cd backend && npm test` (includes
  `no-certification-claims.spec.ts`, which already covers the new `backend/src/orgs/**` files and
  the new README section) required as a check on every phase below.

---

## Phase Dependency Map

- **Phase 0** (rollup computation + parity test): depends on nothing new. Creates:
  `backend/src/orgs/org-rollup.service.ts` (public-repos-only for now — the `requestingAccountId`
  parameter exists in the signature from the start but Phase 0's own tests only exercise the
  `null` branch), its integration spec, and one additive test in `src/multi-repo.spec.ts`. No
  route yet. Enables Phase 1 (needs a working service to wire a controller to).
- **Phase 1** (`GET /orgs/:org/rollup`, public-only): depends on Phase 0's service. Creates:
  `backend/src/orgs/orgs.controller.ts`, `orgs.module.ts`, wires `OrgsModule` into
  `app.module.ts`, e2e spec covering the public-only + empty-org-state 404 contract. Enables
  Phase 2 (needs a live route to extend with private-tier inclusion).
- **Phase 2** (private-tier inclusion): depends on Phase 1's live route and Phase 0's service
  signature already accepting `requestingAccountId`. Extends: the controller's
  `orgName === org` check is wired in for real (Phase 1 already computed it but Phase 0's SQL
  path for the private branch gets its first real test coverage here); e2e tests for
  owner-vs-non-owner. **HITL checkpoint** (see Phase Autonomy Classification).
- **Phase 3** (docs): depends on all prior phases existing and passing. Updates:
  `backend/README.md` (new section), `ARCHITECTURE.md` (item 3's status note).

---

## Phase 0: `OrgRollupService` — rollup computation + parity test

> **Exit Criteria:** `OrgRollupService.getRollup(org, null)` correctly aggregates an org's public
> repos' latest submissions into an `OrgRollup` (repoCount, averageScorePercent,
> averageLevelIndex, levelCounts), matching `computeRollup`'s rounding/level-count behavior
> exactly, proven by a golden-file parity test against `src/multi-repo.spec.ts`'s new test. No
> HTTP route yet. `cd backend && npm run test:integration` passes; `npm test` (root, from repo
> root) passes for `src/multi-repo.spec.ts`.

### Task 0.1: Golden-value parity fixture on the CLI side (additive test only)
**Files:** Modify `src/multi-repo.spec.ts` (add a new `describe` block; does **not** modify
`src/multi-repo.ts`).

**Step 1 — write the test:**
```ts
describe('runMultiRepoAudit — golden values for backend org-rollup parity test (see backend/test/integration/org-rollup.service.int-spec.ts)', () => {
  it('level-0 + level-4 fixture pair produces these exact numbers', async () => {
    const result = await runMultiRepoAudit([
      { id: 'repo-zero', path: LEVEL_0_FIXTURE },
      { id: 'repo-four', path: LEVEL_4_FIXTURE },
    ]);

    expect(result.results[0]!.report!.score.percent).toBe(15);
    expect(result.results[0]!.report!.level).toMatchObject({ index: 0, name: 'Unharnessed' });
    expect(result.results[1]!.report!.score.percent).toBe(95);
    expect(result.results[1]!.report!.level).toMatchObject({ index: 4, name: 'Self-correcting' });

    expect(result.rollup).toMatchObject({
      repoCount: 2,
      averageScorePercent: 55,
      averageLevelIndex: 2,
      levelCounts: { Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 },
    });
  });
});
```
**Step 2 — run it:** `npm test -- src/multi-repo.spec.ts` (from repo root). Expected: PASS
immediately (these are the real, already-verified numbers this fixture pair produces today — this
test locks them in as a regression guard and as the parity anchor for Task 0.3, it is not
expected to fail first).

**Step 3 — commit:** `test: lock in golden rollup values for level-0/level-4 fixture pair (backend org-rollup parity anchor)`

### Task 0.2: `OrgRollupService.getRollup` — SQL aggregation, public-only path
**Files:**
- Create: `backend/src/orgs/org-rollup.service.ts`
- Create: `backend/test/integration/org-rollup.service.int-spec.ts`

**Step 1 — write the failing integration tests** (mirror `query.service.int-spec.ts`'s
Testcontainers setup exactly — same `PostgreSqlContainer`/migrations-array/`beforeEach`-truncate
pattern):
```ts
// org-rollup.service.int-spec.ts (excerpt — full file mirrors query.service.int-spec.ts's setup)
it('aggregates 2 public repos in the same org into a correct rollup', async () => {
  const account = await createAccount('acme');
  await seedSubmission(account.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
  await seedSubmission(account.id, 'acme/gadgets', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

  const rollup = await orgRollupService.getRollup('acme', null);

  expect(rollup).toMatchObject({
    org: 'acme',
    repoCount: 2,
    averageScorePercent: 55,
    averageLevelIndex: 2,
    levelCounts: { Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 },
  });
});

it('only counts the LATEST submission per repo, not every historical row', async () => {
  const account = await createAccount('acme');
  const repo = await seedSubmission(account.id, 'acme/widgets', { score: '10', scannedAt: '2026-08-01T00:00:00Z', visibility: 'public' });
  await seedSubmission(account.id, 'acme/widgets', { score: '90', scannedAt: '2026-08-10T00:00:00Z', visibility: 'public' }, repo);

  const rollup = await orgRollupService.getRollup('acme', null);

  expect(rollup.repoCount).toBe(1);
  expect(rollup.averageScorePercent).toBe(90);
});

it('excludes private repos when requestingAccountId is null', async () => {
  const account = await createAccount('acme');
  await seedSubmission(account.id, 'acme/secret', { score: '50', visibility: 'private' });

  const rollup = await orgRollupService.getRollup('acme', null);

  expect(rollup.repoCount).toBe(0);
});

it('handles an unrecognized level.name without dropping or crashing', async () => {
  const account = await createAccount('acme');
  await seedSubmission(account.id, 'acme/widgets', { score: '50', level: { index: 2, name: 'Some Future Level' }, visibility: 'public' });

  const rollup = await orgRollupService.getRollup('acme', null);

  expect(rollup.levelCounts['Some Future Level']).toBe(1);
  expect(rollup.repoCount).toBe(1);
});

it('returns the zero-repo shape for an org with no matching repos, never throws', async () => {
  const rollup = await orgRollupService.getRollup('nonexistent-org', null);
  expect(rollup).toMatchObject({ org: 'nonexistent-org', repoCount: 0, averageScorePercent: 0, averageLevelIndex: 0 });
  expect(rollup.levelCounts).toMatchObject({ Unharnessed: 0, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 0 });
});
```
**Step 2 — run, verify FAIL:** `cd backend && npm run test:integration -- org-rollup.service.int-spec` — expect FAIL (`OrgRollupService` doesn't exist yet).

**Step 3 — implement** `OrgRollupService` per the design doc's exact SQL (the shared `WITH latest
AS (...)` CTE, Query A totals, Query B level counts, `round2`, level-count initialize-then-overlay
logic). Constructor takes `accountsRepo`/`reposRepo`/`submissionsRepo` (all three already exist,
`TypeOrmModule.forFeature` wiring happens in Task 1.1's module). `getRollup(org, requestingAccountId)`
signature accepts `requestingAccountId: string | null` from the start (Phase 2 is the first phase
to pass a non-null value in a real test, but the parameter and SQL predicate exist here). Apply
`Number(...)` to every value read back from a `numeric`/`bigint`-typed column (`avgScore`,
`avgLevelIndex`, each level-count `count`) before returning — the pg driver returns these as
strings, not numbers, by default (see Codebase Reality Check).

**Step 4 — run, verify PASS:** `cd backend && npm run test:integration -- org-rollup.service.int-spec` — expect PASS, all 5 tests.

**Step 5 — commit:** `feat(backend): add OrgRollupService (GROUP BY/AVG/COUNT org rollup aggregation)`

### Task 0.3: Golden-file parity test between `OrgRollupService` and `src/multi-repo.spec.ts`
**Files:** Modify `backend/test/integration/org-rollup.service.int-spec.ts` (add one more test to
the same file created in Task 0.2 — no new file).

**Step 1 — write the test** (mirrors Task 0.1's exact literal input values):
```ts
it('golden-file parity with src/multi-repo.spec.ts\'s level-0/level-4 fixture-pair test (see that file)', async () => {
  const account = await createAccount('acme');
  await seedSubmission(account.id, 'acme/repo-zero', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
  await seedSubmission(account.id, 'acme/repo-four', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

  const rollup = await orgRollupService.getRollup('acme', null);

  // IDENTICAL to src/multi-repo.spec.ts Task 0.1's golden numbers for the 4 shared fields.
  expect(rollup.repoCount).toBe(2);
  expect(rollup.averageScorePercent).toBe(55);
  expect(rollup.averageLevelIndex).toBe(2);
  expect(rollup.levelCounts).toMatchObject({ Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 });
});
```
**Step 2 — run, verify PASS** (this should already pass given Task 0.2's implementation — it is a
parity assertion, not new behavior): `cd backend && npm run test:integration -- org-rollup.service.int-spec`.

**Step 3 — commit:** `test(backend): golden-file parity test for OrgRollupService vs. src/multi-repo.ts's computeRollup`

---

## Phase 1: `GET /orgs/:org/rollup` — public-only route + empty-org-state 404 contract

> **Exit Criteria:** `GET /orgs/:org/rollup` (unauthenticated) returns 200 with the correct rollup
> for an org with public repos, and 404 (argument-less, identical shape) for an unknown org, an
> org with zero repos, and an org with only private repos. `cd backend && npm run
> test:integration` passes.

### Task 1.1: `OrgsController` + `OrgsModule`, wired into `AppModule`
**Files:**
- Create: `backend/src/orgs/orgs.controller.ts`, `backend/src/orgs/orgs.module.ts`
- Modify: `backend/src/app.module.ts` (add `OrgsModule` to `imports: [...]` — no new entity
  registration needed, `Account`/`Repo`/`Submission` are already in the root `entities: [...]`
  array)

**Step 1 — implement the controller** (no test yet — Task 1.2 adds e2e coverage for this same
controller; this task is the minimal scaffold + wiring):
```ts
@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgRollupService: OrgRollupService) {}

  @Get(':org/rollup')
  @UseGuards(OptionalApiKeyGuard)
  async getRollup(@Param('org') org: string, @Req() req: RequestWithAccount) {
    const requestingAccountId = req.account?.orgName === org ? req.account.id : null;
    const rollup = await this.orgRollupService.getRollup(org, requestingAccountId);
    if (rollup.repoCount === 0) {
      throw new NotFoundException();
    }
    return rollup;
  }
}
```
`orgs.module.ts` mirrors `query.module.ts`'s shape: `imports:
[TypeOrmModule.forFeature([Account, Repo, Submission])]`, `controllers: [OrgsController]`,
`providers: [OrgRollupService, OptionalApiKeyGuard]`.

**Step 2 — wire into `app.module.ts`:** add `import { OrgsModule } from './orgs/orgs.module';`
and `OrgsModule` to the `imports: [...]` array (alongside `QueryModule`, `AccreditationModule`,
etc.).

**Step 3 — verify the app still boots:** `cd backend && npm run build` (typecheck) then `docker
compose up -d --wait && curl -sf http://localhost:3000/health/db` — expect `{"status":"ok"}`
(confirms no DI-wiring regression before Task 1.2's real tests).

**Step 4 — commit:** `feat(backend): add OrgsController scaffold (GET /orgs/:org/rollup, public-only)`

### Task 1.2: e2e tests — public-only visibility + empty-org-state 404 contract
**Files:** Create `backend/test/e2e/orgs-rollup.e2e-spec.ts` (mirrors
`query-public-list.e2e-spec.ts`'s Testcontainers + Nest app bootstrap + supertest wiring exactly
— but NOT its `seedSubmission` helper signature verbatim: that file's real helper is
`seedSubmission(repoId, overrides: {scannedAt?, score?}, repoOverrides: {visibility?})` with no
`level` override, and hardcodes `level: {index: 1, name: 'L1'}` on every insert. This new spec
needs a locally-written/extended seed helper that accepts a `level` override — do not go looking
for a shared helper with that signature, it doesn't exist yet).

**Step 1 — write the failing tests:**
```ts
it('GET /orgs/:org/rollup returns the aggregate for an org\'s public repos, unauthenticated', async () => {
  await seedSubmission('acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
  await seedSubmission('acme/gadgets', { score: 95, level: { index: 4, name: 'Self-correcting' } });

  const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);

  expect(res.body).toMatchObject({ org: 'acme', repoCount: 2, averageScorePercent: 55, averageLevelIndex: 2 });
});

it('returns 404 for an org that has never been seen', async () => {
  await request(app.getHttpServer()).get('/orgs/never-seen/rollup').expect(404);
});

it('returns 404 for an org whose only repo is private, unauthenticated', async () => {
  await seedSubmission('acme/secret', { score: 50 }, { visibility: 'private' });
  await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(404);
});

it('excludes a private repo from an unauthenticated org rollup that also has public repos', async () => {
  await seedSubmission('acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
  await seedSubmission('acme/secret', { score: 95 }, { visibility: 'private' });

  const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);

  expect(res.body.repoCount).toBe(1);
  expect(res.body.averageScorePercent).toBe(15);
});
```
**Step 2 — run, verify FAIL then PASS:** `cd backend && npm run test:integration -- orgs-rollup.e2e-spec`.

**Step 3 — commit:** `test(backend): e2e coverage for GET /orgs/:org/rollup (public-only + empty-org-state 404 contract)`

---

## Phase 2: Private-tier inclusion (HITL checkpoint)

> **Exit Criteria:** An authenticated request from the org's own owning account (`Authorization:
> Bearer <apiKey>` matching that org) sees its private repos folded into the same rollup. A
> request authenticated as a **different** account still only sees public repos (same as
> unauthenticated) — proven by a live adversarial-style test with two distinct accounts, mirroring
> the original live-backend build's Phase 4 tenant-isolation test shape. `cd backend && npm run
> test:integration` passes; the HITL checkpoint below is signed off before this phase is
> considered done.

### Task 2.1: Confirm the SQL private-inclusion predicate under real cross-account data
**Files:** Modify `backend/test/integration/org-rollup.service.int-spec.ts` (add tests to the
same file — no new file; these exercise the `requestingAccountId` branch Task 0.2's service
signature already supports).

**Step 1 — write the failing tests:**
```ts
it('includes the owning account\'s own private repo when requestingAccountId matches', async () => {
  const account = await createAccount('acme');
  await seedSubmission(account.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
  await seedSubmission(account.id, 'acme/secret', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'private' });

  const rollup = await orgRollupService.getRollup('acme', account.id);

  expect(rollup.repoCount).toBe(2);
  expect(rollup.averageScorePercent).toBe(55);
});

it('NEVER includes a private repo when requestingAccountId belongs to a DIFFERENT account, even for the correct org string', async () => {
  const owner = await createAccount('acme');
  const attacker = await createAccount('mallory-corp');
  await seedSubmission(owner.id, 'acme/secret', { score: '95', visibility: 'private' });

  // Simulates a caller who is authenticated as SOME account but passes 'acme' as the org --
  // the controller (Task 1.1/2.2) would never construct this call in practice (it only ever
  // passes attacker.id when req.account.orgName === 'acme', which mallory-corp's account never
  // satisfies), but the SERVICE-level predicate itself must independently reject this too, as a
  // defense-in-depth property, not solely relying on the controller's own check being correct.
  const rollup = await orgRollupService.getRollup('acme', attacker.id);

  expect(rollup.repoCount).toBe(0);
});
```
**Step 2 — run, verify PASS** (Task 0.2's SQL predicate should already satisfy this — this task
proves it under adversarial cross-account data, it is not expected to require new implementation
code; if it fails, the SQL predicate has a real bug and must be fixed here before proceeding):
`cd backend && npm run test:integration -- org-rollup.service.int-spec`.

**Step 3 — commit:** `test(backend): prove OrgRollupService's private-tier inclusion is account-bound under cross-account data`

### Task 2.2: e2e tests — authenticated owner vs. non-owner
**Files:** Modify `backend/test/e2e/orgs-rollup.e2e-spec.ts` (add tests to the same file created
in Task 1.2).

**Step 1 — write the failing tests:**
```ts
it('an authenticated owning account sees its private repos folded into its own org rollup', async () => {
  const { apiKey } = await registerAccount('acme'); // mirrors query-private.e2e-spec.ts's registerAccount helper
  await seedSubmission('acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
  await seedSubmissionForAccount('acme', 'acme/secret', { score: 95, level: { index: 4, name: 'Self-correcting' } }, { visibility: 'private' });

  const res = await request(app.getHttpServer())
    .get('/orgs/acme/rollup')
    .set('Authorization', `Bearer ${apiKey}`)
    .expect(200);

  expect(res.body).toMatchObject({ repoCount: 2, averageScorePercent: 55 });
});

it('an authenticated DIFFERENT account does not see acme\'s private repos', async () => {
  const { apiKey: malloryKey } = await registerAccount('mallory-corp');
  await seedSubmission('acme/widgets', { score: 15 });
  await seedSubmissionForAccount('acme', 'acme/secret', { score: 95 }, { visibility: 'private' });

  const res = await request(app.getHttpServer())
    .get('/orgs/acme/rollup')
    .set('Authorization', `Bearer ${malloryKey}`)
    .expect(200);

  expect(res.body.repoCount).toBe(1); // only the public repo -- identical to the unauthenticated case
});

it('a malformed Authorization header degrades to unauthenticated, never 401/500, for this read endpoint', async () => {
  await seedSubmission('acme/widgets', { score: 15 });
  const res = await request(app.getHttpServer())
    .get('/orgs/acme/rollup')
    .set('Authorization', 'not-a-bearer-token')
    .expect(200);
  expect(res.body.repoCount).toBe(1);
});
```
**Step 2 — run, verify FAIL then PASS:** `cd backend && npm run test:integration -- orgs-rollup.e2e-spec`.

**Step 3 — commit:** `feat(backend): confirm private-tier inclusion in GET /orgs/:org/rollup for the owning account`

### HITL Checkpoint (required before Phase 2 is marked done)

Mirrors the original live-backend build's Phase 4 sign-off precedent (the last time this codebase
extended private-repo visibility logic). Before proceeding to Phase 3, a human must review and
sign off on:
1. Task 2.1's account-bound predicate test (`requestingAccountId` from a different account never
   includes another org's private repo) — confirm this is asserted at the **service** level (SQL
   predicate), not solely the controller/e2e level, as a defense-in-depth property.
2. Task 2.2's e2e proof that a non-owning authenticated caller sees exactly the same result as an
   unauthenticated caller (no partial leak, no error, no behavioral difference beyond
   authentication itself).
3. The malformed-`Authorization`-header test confirming `OptionalApiKeyGuard`'s existing
   never-reject behavior is unaffected by this new consumer of it.

If a live/adversarial hunt (mirroring the original Phase 4's live adversarial testing) is run
during BUILD and finds any breach, this phase does not proceed to sign-off until fixed and
re-verified.

---

## Phase 3: Docs

> **Exit Criteria:** `backend/README.md` documents `GET /orgs/:org/rollup` (request, response
> shape, visibility behavior, empty-org-state contract) in the same style as the existing
> "Evidence endpoint"/"Accreditation read endpoints" sections. `ARCHITECTURE.md`'s item 3 gets a
> "Status (date): ..." note mirroring items 1-2's own convention. `cd backend && npm test` passes
> (confirms the new README section doesn't trip `no-certification-claims.spec.ts`).

### Task 3.1: `backend/README.md` — new "Org rollup endpoint" section
**Files:** Modify `backend/README.md` (add a new `###`-level section after "Accreditation read
endpoints", before "Canonical payload contract" — or wherever the doc-syncer/human reviewer judges
reads best structurally; content, not exact placement, is load-bearing).

Document: the route, the two visibility tiers (mirrors the "Trust-tier model" section's own
style), the exact empty-org-state 404 contract from the design doc (spell out the three
indistinguishable 404 cases explicitly, same as how the existing README spells out the
private-repo-vs-never-existed 404 case for `GET /repos/:org/:repo`), the response shape
(`org, repoCount, averageScorePercent, averageLevelIndex, levelCounts`), and the one explicit
"known limitation" callout: this rollup has no relationship to `harnesslens multi`/`runMultiRepoAudit`
beyond conceptual field-name parity — running `harnesslens multi` locally does not populate this
endpoint; only real `POST /submissions` traffic does.

**Verification:** `cd backend && npm test` (confirms `no-certification-claims.spec.ts`'s
`backend/README.md` check still passes — the new copy language should read naturally without
tripping the forbidden-phrase regex; if it does trip, rephrase, don't weaken the guardrail).

**Commit:** `docs(backend): document GET /orgs/:org/rollup`

### Task 3.2: `ARCHITECTURE.md` — status update for roadmap item 3
**Files:** Modify `ARCHITECTURE.md` (the bullet at the "Future direction" section starting "How
this relates to the existing `runMultiRepoAudit` rollup...").

Add a "Status (date): built and verified" note mirroring items 1-2's exact convention (see
current file content around that bullet for the precise style to match) — name the design/plan
docs, the one-line summary of what shipped (`GET /orgs/:org/rollup`, new `backend/src/orgs/`
module, zero changes to `src/multi-repo.ts`), and the empty-org-state 404 contract as the one
non-obvious design decision worth surfacing at this level (mirrors how item 2's status note calls
out its own most load-bearing decision, the account-bound signing-key check).

**Commit:** `docs: update ARCHITECTURE.md org-rollup roadmap status (item 3)`

---

## Risks And Mitigations

| Risk | P | I | Score | Mitigation |
|---|---|---|---|---|
| The two-query (totals + level counts) design has a small race window — a submission arriving between them could make `levelCounts` sum to a different total than `repoCount` by one | 2 | 1 | 2 | Explicitly accepted, documented risk (Durable Decision 11) — same class as this codebase's already-accepted `submittedAt`/`scannedAt` tie-break risk; revisit only if a batch-insert path is ever added (same trigger condition already documented for that prior risk) |
| A new aggregate endpoint mishandles the private/public filter, leaking a private repo's score into another account's or the public's rollup average | 2 | 5 | 10 | Two-independent-layers pattern (Task 2.1's service-level defense-in-depth test + Task 2.2's e2e proof); Phase 2 HITL checkpoint required before sign-off; `critical_path` verification rigor applied to this specific phase |
| The duplicated rollup arithmetic (backend vs. `src/multi-repo.ts`) silently drifts (rounding, level-count key handling) | 2 | 2 | 4 | Golden-file parity test (Phase 0, Task 0.1/0.3) using literal captured numbers on both sides |
| An unrecognized `level.name` (allowed by `CreateSubmissionDto`'s loose validation) breaks the level-count aggregation | 2 | 2 | 4 | Real `GROUP BY level->>'name'` (not a hardcoded name list), explicit test (Task 0.2) |
| Building this before enough orgs are actively submitting makes the endpoint mostly empty/low-value at launch | 3 | 2 | 6 | Already-accepted, documented adoption-question risk for the entire live-backend initiative — the deferred `harnesslens multi --submit` CLI bootstrap (separate work item) is the natural future adoption lever, not addressed here |

---

## Acceptance Checks

- `cd backend && npm run typecheck` and `npm run build` pass.
- `cd backend && npm test` passes, including `no-certification-claims.spec.ts` against the new
  `backend/src/orgs/**` files and the new README section.
- `cd backend && npm run test:integration` passes: `org-rollup.service.int-spec.ts` (Phases 0 and
  2's service-level tests) and `orgs-rollup.e2e-spec.ts` (Phases 1 and 2's HTTP-level tests).
- `npm test -- src/multi-repo.spec.ts` (repo root) passes, including Task 0.1's new golden test.
- Manual smoke check: `cd backend && docker compose up -d --wait`, seed one public submission via
  `POST /submissions`, `curl -sf http://localhost:3000/orgs/<org>/rollup` returns 200 with
  `repoCount: 1`; `curl -sf http://localhost:3000/orgs/definitely-not-a-real-org/rollup` returns
  404.
- Phase 2's HITL checkpoint is explicitly signed off before this plan is considered complete.
- `backend/README.md` and `ARCHITECTURE.md` updated (Phase 3).

## Success Criteria

- [ ] All unit/integration/e2e tests above pass.
- [ ] `GET /orgs/:org/rollup` correctly aggregates public repos for unauthenticated callers.
- [ ] The owning account additionally sees its own private repos folded into the same rollup;
      no other account ever does.
- [ ] The empty-org-state 404 contract is indistinguishable across all three triggering cases.
- [ ] The golden-file parity test proves the 4 shared fields match `src/multi-repo.ts`'s own
      `computeRollup` for the same logical input.
- [ ] `src/multi-repo.ts` has zero diff.
- [ ] Docs updated (`backend/README.md`, `ARCHITECTURE.md`).
- [ ] No regressions (`cd backend && npm test && npm run test:integration`; repo-root `npm test`).
