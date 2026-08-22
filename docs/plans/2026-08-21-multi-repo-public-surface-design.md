# Org Rollup Endpoint (`GET /orgs/:org/rollup`) — Design

> **Status:** Direction approved by the user as-is on top of
> `docs/plans/2026-08-21-multi-repo-public-surface-plan.md`'s decision RFC (Option A: a new
> backend read endpoint, not a change to `src/multi-repo.ts`). This design fills in the
> implementation-level detail (SQL aggregation shape, response contract, empty-org-state
> contract) that the RFC deliberately left for execution-plan time. See the plan file for the
> full alternatives comparison, rejected options, and security/trust-boundary mapping — this
> document does not repeat those, only extends them.

## Purpose

Close the "no public/external-facing surface" half of `ARCHITECTURE.md`'s roadmap item 3 by
adding one new read endpoint, `GET /orgs/:org/rollup`, that computes a `MultiRepoRollup`-shaped
aggregate (`repoCount`, `averageScorePercent`, `averageLevelIndex`, `levelCounts`) over an org's
already-submitted, currently-visible-to-the-caller repos in `backend/`'s Postgres database — the
first aggregate/`GROUP BY`-shaped endpoint this backend has ever shipped.

## Users

- Anyone (unauthenticated) checking a public org's aggregate posture across its submitted repos
  — the same audience `GET /repos` already serves, one level up (fleet view, not per-repo).
- An org's own account holder (authenticated via `Authorization: Bearer <apiKey>`), who
  additionally sees their private repos folded into their own org's aggregate — mirrors the
  existing private-tier read pattern on `GET /repos/:org/:repo`.

## Current State (Codebase Reality Check)

Verified directly from the repository (see the plan file's own Codebase Reality Check section
for the full list; the load-bearing facts for this design specifically):

- `backend/src/query/query.service.ts`'s `listPublicLatest()` already does one `DISTINCT ON
  (s.repo_id)` raw SQL query to get "latest submission per repo" — the only aggregation-shaped
  precedent in this codebase. No endpoint anywhere does `GROUP BY`/`AVG`/`COUNT` today.
- `accounts.orgName` is unique; `repos.accountId` references `accounts.id`; `repos.repoId` is
  unique and always `"org/repo"`-shaped. An account and its org are 1:1 — there is no
  multi-account-per-org or multi-org-per-account model anywhere in this schema.
- `submissions.level` is a `jsonb` column storing an object shaped like `LevelInfo`
  (`{ index: number, name: string, nextLevelGaps: string[] }`). `CreateSubmissionDto`'s nested
  `LevelDto` only validates `@IsNumber() index` and `@IsString() name` — **it does not restrict
  `name` to the CLI's own `LEVEL_NAMES` set** (`src/level-requirements.ts`). A submission with an
  unrecognized level name is a real, currently-possible state, not a hypothetical — this design's
  level-count aggregation must not assume a closed 5-name set.
- `submissions.score` is `numeric(5,2)`; the `pg` driver returns `numeric` and `bigint` (e.g.
  `COUNT(*)`) columns as strings unless explicitly cast in SQL (`::int`, or `Number(...)` in JS
  after the fact) — an already-established gotcha in this codebase (`Number(submission.score)`
  throughout `query.service.ts`).
- `backend/src/no-certification-claims.spec.ts` (merged, confirmed present on disk as of this
  design) now walks **all** of `backend/src/**` (excluding `backend/src/accreditation/**`) and
  `backend/README.md` — a new `backend/src/orgs/**` module and its README section are
  automatically covered by this existing guardrail; no new guardrail spec is needed for this
  feature (this corrects an earlier project-memory note claiming backend/ has no such coverage —
  that was true before the formal-certification work merged, and is stale now).
- `src/multi-repo.ts`'s `computeRollup` is a private, unexported function — the parity test this
  design requires cannot import it directly (no npm workspace link either way). Verified by
  direct execution against this repo's own committed fixtures (`test/fixtures/level-0`,
  `test/fixtures/level-4`) via `runMultiRepoAudit`, the exact golden numbers this design's parity
  test locks in are: `level-0` → `score.percent: 15`, `level: { index: 0, name: 'Unharnessed' }`;
  `level-4` → `score.percent: 95`, `level: { index: 4, name: 'Self-correcting' }`; rollup over
  both → `repoCount: 2, averageScorePercent: 55, averageLevelIndex: 2, levelCounts: {
  Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 }`.

## Architecture

### Where the new code lives

A new, structurally separate `backend/src/orgs/` module — not an addition to
`backend/src/query/`, per the "new sibling service" convention this codebase already established
twice (`QueryService` vs. a hypothetical extension; `AccreditationService` living next to, not
inside, `SubmissionsService`). Reason: `QueryService`'s constructor
(`reposRepo, submissionsRepo`) is instantiated directly (no DI container) at 8+ call sites across
its own and other test files; adding a third constructor dependency (`accountsRepo`, needed to
resolve `org_name` → `account_id`) for an unrelated aggregate-read concern would force a diff
across every one of those call sites for no benefit. A new `OrgRollupService` with its own
3-repository constructor (`accountsRepo`, `reposRepo`, `submissionsRepo`) avoids that blast
radius entirely.

Files:
- `backend/src/orgs/org-rollup.service.ts` — the SQL aggregation.
- `backend/src/orgs/orgs.controller.ts` — `GET /orgs/:org/rollup`.
- `backend/src/orgs/orgs.module.ts` — wires the above + `OptionalApiKeyGuard`, imports
  `TypeOrmModule.forFeature([Account, Repo, Submission])` (all three entities already exist; no
  migration).
- `backend/src/app.module.ts` — add `OrgsModule` to `imports: [...]` (no new entity to register
  in the root `entities: [...]` array — `Account`/`Repo`/`Submission` are already there).

### The aggregate SQL design

**Decision: two sequential raw SQL queries per request, sharing an identical `WITH latest AS
(...)` CTE text, not one combined query.** A single combined query (e.g. folding the per-level
`GROUP BY` result into a `json_agg` alongside the scalar totals in one round trip) was considered
and rejected for v1: it is meaningfully harder to read, test, and debug for the first aggregate
endpoint this backend has ever shipped, for a benefit (perfect two-query atomicity) that is
already an accepted, documented, low-severity risk here — see the plan's Risks table. Both
queries filter identically; a submission arriving in the gap between them could, in the
theoretical worst case, make `levelCounts`' values sum to a different total than `repoCount` by
one. This is the same class of accepted, documented risk this codebase already carries elsewhere
(e.g. the `submittedAt`/`scannedAt` tie-break risk documented in project memory) — not a new
precedent.

Shared latest-per-repo CTE (identical text in both queries below):

```sql
WITH latest AS (
  SELECT DISTINCT ON (s.repo_id)
    s.score AS score,
    s.level AS level
  FROM submissions s
  INNER JOIN repos r ON r.id = s.repo_id
  INNER JOIN accounts a ON a.id = r.account_id
  WHERE a.org_name = $1
    AND (r.visibility = 'public' OR ($2::uuid IS NOT NULL AND r.account_id = $2))
  ORDER BY s.repo_id, s.scanned_at DESC, s.submitted_at DESC
)
```

- `$1` = the requested `org` (route param), always bound as a query parameter — never
  string-interpolated, so there is no SQL-injection surface regardless of what characters a
  caller puts in the URL segment (this backend has no format constraint on `org_name` today; see
  Codebase Reality Check).
- `$2` = the requesting account's own `id` **only when that account owns this exact org**
  (`req.account?.orgName === org`, a plain string compare against the already-authenticated
  account — no extra DB round trip), else `null`. This is the controller-level access decision
  (tenant-isolation "layer (a)"); the SQL's own `r.account_id = $2` predicate is the mandatory
  DB-level filter (tenant-isolation "layer (b)") — the same two-independent-layers discipline
  `getPrivateHistory` already established. There is no code path that can pass a caller-supplied
  `accountId` straight through without the `orgName` ownership check happening first.
- Reuses `listPublicLatest()`'s exact `ORDER BY s.repo_id, s.scanned_at DESC, s.submitted_at
  DESC` tie-break — the same reason it exists there (a `scannedAt`-only tie-break has no
  Postgres-guaranteed ordering) applies identically here.

Query A — totals:

```sql
<the CTE above>
SELECT
  COUNT(*)::int AS "repoCount",
  COALESCE(AVG(score), 0) AS "avgScore",
  COALESCE(AVG((level->>'index')::numeric), 0) AS "avgLevelIndex"
FROM latest
```

Query B — level counts (a real `GROUP BY`, not a hardcoded `LEVEL_NAMES` `FILTER` list — see
Codebase Reality Check on why an unrecognized level name is a real possible state):

```sql
<the CTE above>
SELECT level->>'name' AS "levelName", COUNT(*)::int AS "count"
FROM latest
GROUP BY level->>'name'
```

### Reconstructing `levelCounts` in application code

`computeRollup`'s own behavior (`src/multi-repo.ts:56-73`) is: initialize a key for every name in
`LEVEL_NAMES` to `0`, then increment whichever key each successful report's `level.name` actually
is — silently adding a new key if that name isn't one of the initialized five. `OrgRollupService`
reproduces this exact behavior without needing the *actual* `LEVEL_NAMES` import (no npm link):

```ts
const ORG_ROLLUP_LEVEL_NAMES = ['Unharnessed', 'Documented', 'Guided', 'Sensing', 'Self-correcting'] as const;
// Duplicated from src/level-requirements.ts's LEVEL_NAMES export -- no npm workspace link
// between this package and the CLI (Durable Decision 3). Kept in sync by the golden-file parity
// test (Task 0.1/0.3), not by import.

function round2(n: number): number {
  return Math.round(n * 100) / 100; // duplicated from computeRollup's own rounding formula
}

const levelCounts: Record<string, number> = {};
for (const name of ORG_ROLLUP_LEVEL_NAMES) levelCounts[name] = 0;
for (const row of levelCountRows) levelCounts[row.levelName] = Number(row.count);
```

### Response contract

```ts
export interface OrgRollup {
  org: string;
  repoCount: number;
  averageScorePercent: number;
  averageLevelIndex: number;
  levelCounts: Record<string, number>;
}
```

Deliberately **omits** `failedCount` — that field describes a local audit run's per-entry
failure count (`RepoAuditResult.error`), a concept that has no equivalent here: a row in
`submissions` is, by construction, an already-successful, already-persisted scan. There is no
"failed repo" state to count on this read path. This is conceptual parity (same mental model,
same 4 shared fields), never byte-identical response parity — consistent with the RFC's own
framing ("conceptual parity, not code sharing").

`org` is a convenience echo field with no equivalent in `MultiRepoRollup` (which has no need to
echo an org, since a CLI invocation already knows what it scanned). Added here because this is an
HTTP response with no other identifying context otherwise. Excluded from the parity test, which
only compares the 4 fields both shapes genuinely share.

## Empty-Org-State Contract (resolved, not left open)

**Decision: `GET /orgs/:org/rollup` returns 404 (argument-less `NotFoundException`, identical to
every other Query API 404) whenever the caller-visible rollup has `repoCount === 0`, for any
reason — unknown org, an org with zero repos at all, or an org whose repos are all private and
the caller doesn't own them. Returns 200 with the full `OrgRollup` body whenever
`repoCount >= 1`.**

Rationale: this generalizes the existing per-repo rule (`GET /repos/:org/:repo` 404s identically
for "never existed" and "private, not yours" — see `QueryController.resolvePrivateAwareHistory`)
to the org level, rather than inventing a new empty-state convention. The alternative
(`200` with an all-zero `OrgRollup` body always, treating "doesn't exist" the same as
"exists but content is filtered to nothing") was considered and rejected: it would make an org
that is registered (via `POST /accounts`) but has only private repos an org whose *existence* a
non-owning caller could newly confirm via a 200 response — a strictly worse privacy posture than
today, where `GET /repos`'s full public listing already makes an org with zero visible repos
functionally indistinguishable from a non-existent one. Folding the `repoCount === 0` check into
this single condition also means the controller never needs a separate "does an `accounts` row
exist for this `org_name`" existence check — it is implied by the rollup query itself, so there
is exactly one code path, not two.

This exact contract is a required test in Task 1's edge-case catalog (see the plan): unknown org
→ 404; org with a repo but zero submissions ever → 404 (repos only exist once a submission
provisions them, so this state only arises for an explicitly `POST /accounts`-registered org that
never received a submission); org with only private repos, unauthenticated → 404; same org,
authenticated as the owner → 200 with the private repo folded in.

## Data Flow

```
GET /orgs/acme/rollup
  Authorization: Bearer <optional>
        │
        ▼
OptionalApiKeyGuard  (resolves req.account if a valid bearer token is presented; never rejects)
        │
        ▼
OrgsController.getRollup(org='acme', req)
  - includePrivate = req.account?.orgName === 'acme'
  - requestingAccountId = includePrivate ? req.account.id : null
        │
        ▼
OrgRollupService.getRollup('acme', requestingAccountId)
  - Query A (totals) + Query B (level counts), same WHERE-scoped CTE
  - returns OrgRollup (repoCount may be 0)
        │
        ▼
OrgsController: repoCount === 0 ? throw NotFoundException() : return rollup
```

## Testing Strategy

- **Integration (real Postgres, ephemeral Testcontainers) — primary coverage.** SQL/jsonb
  correctness (the `level->>'index'`/`level->>'name'` extraction, the rounding, the
  latest-per-repo-only behavior, an unrecognized level name) is exactly the class of bug this
  codebase has already learned is invisible to in-memory-object unit tests (jsonb key reordering
  was one such prior finding) — `OrgRollupService` is tested primarily via
  `backend/test/integration/org-rollup.service.int-spec.ts`, mirroring
  `query.service.int-spec.ts`'s own approach for `getPrivateHistory` (also DB-query-heavy).
- **e2e (full Nest app + Testcontainers + supertest).** `backend/test/e2e/orgs-rollup.e2e-spec.ts`
  — the full empty-org-state contract, guard wiring, and public/private visibility over real HTTP,
  mirroring `query-private.e2e-spec.ts`'s structure.
- **Golden-file parity (cross-package, no shared import).** `src/multi-repo.spec.ts` gets one new,
  additive test asserting the exact golden numbers captured in Codebase Reality Check above for
  the `level-0`/`level-4` fixture pair (does not modify `src/multi-repo.ts` itself — see Durable
  Decision 1, unaffected by a test-only addition to its sibling spec file).
  `org-rollup.service.int-spec.ts` gets a matching test: seed two submissions with the identical
  literal `score`/`level` values, assert the identical `repoCount`/`averageScorePercent`/
  `averageLevelIndex`/`levelCounts` numbers, cross-referenced by comment to the CLI-side test —
  the same "duplicated, golden-string-asserted, cross-referenced by comment" mechanism
  `canonical-payload.spec.ts` (CLI) and `canonical-payload.spec.ts` (backend) already use for
  parity, not a shared fixture file.

## Questions The RFC Left Open — Now Resolved

Per the user's explicit approval, restated here as settled (not reopened by this design):

- **v1 scope: per-org**, not global cross-org. (User-approved, unchanged from the RFC's own
  recommendation.)
- **`harnesslens multi --submit` CLI bootstrap: deferred**, a separate, later work item. Not
  included anywhere in this design or the execution plan.
- **Accreditation status field in the rollup response: deferred**, not v1. `OrgRollup` has no
  `accreditedCount` or similar field.
- **Empty-org-state contract: 404-uniform** (see dedicated section above) — the one item the RFC
  explicitly flagged as "decided at execution-plan time," now decided.
- **New `OrgsController` vs. extending `QueryController`: new `OrgsController`** — the other item
  the RFC flagged as a mechanical execution-plan-time choice. `/orgs/...` is a structurally
  different top-level route prefix than `QueryController`'s `@Controller('repos')`; forcing it
  into that controller would mean a controller answering two unrelated route prefixes, which no
  existing controller in this codebase does.
