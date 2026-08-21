# Formal ISO/Accreditation-Style Certification — Design (Decision RFC)

## Purpose

`ARCHITECTURE.md`'s "Future direction" section lists, as its last genuinely-open roadmap item:

> **Formal ISO/accreditation-style certification.** Everything shipped or planned here uses
> "maps to"/"aligned to" language only (see `no-certification-claims.spec.ts`) — no accredited
> pass/fail mechanism against NIST AI RMF or OWASP exists, and building one is a distinct,
> unscoped decision.

This design scopes that decision. It answers: what would a *real* accredited pass/fail verdict
against NIST AI RMF / OWASP Agentic AI Top 10 mean here, who issues it, and how does it coexist
with `no-certification-claims.spec.ts` — the guardrail spec that today forbids `/\bcertified\b|
\biso[- ]?compliant\b|\bverified\s+(harness|repo(?:sitory)?|secure|compliant)\b/i` anywhere in
`src/**/*.ts` (non-spec files), `README.md`, and `ARCHITECTURE.md`.

**The central tension, stated plainly:** `harnesslens` has three separate, already-shipped
commitments that a naive "add a pass/fail check" implementation would violate simultaneously:
1. It is not a certification and asserts no compliance (`README.md` Positioning section, and the
   guardrail spec that enforces it).
2. Its scanner is zero-network, zero-LLM, read-only-filesystem by design
   (`ARCHITECTURE.md` "Determinism/safety guarantees").
3. It "still computes no pass/fail accreditation verdict of its own; it only produces evidence
   that a third party can check" — the explicit boundary the just-shipped evidence-package work
   (`docs/plans/2026-08-19-evidence-package-plan.md`, `docs/plans/2026-08-19-evidence-package-design.md`)
   drew around itself.

This design does not touch any of the three. It scopes a genuinely new, physically and
conceptually separate artifact — an **accreditor** — that consumes the evidence `harnesslens`
already produces and issues its own independently-signed verdict, never blending into
`harnesslens`'s own scanner, CLI, or docs surface.

## Users

- A repo owner who has already produced a signed evidence package (`harnesslens submit --sign`)
  and wants a concrete, auditable PASS/FAIL determination against a named, versioned standard —
  not just a maturity percentage — to hand to a customer, compliance reviewer, or their own
  internal governance process.
- A future real accrediting body (or a customer's own internal audit function) that wants a
  working reference implementation of "how do I turn a harnesslens evidence package into a
  pass/fail verdict" rather than inventing evaluation logic from scratch against the public
  `GET /submissions/:id/evidence` contract.
- Anyone independently verifying a claimed accreditation record, the same way `verify-package`
  already lets anyone independently verify a claimed evidence signature.

## Current State (Codebase Reality Check)

Verified directly from the repository:

- `ARCHITECTURE.md` "Determinism/safety guarantees": the zero-network/zero-LLM/read-only-fs
  guarantee explicitly "governs scanning/auditing specifically"; `keygen`/`submit`/
  `verify-package` are already-established, explicit, opt-in exceptions to the network-call part
  of that guarantee (never to the LLM-free or repo-read-only parts). This precedent is directly
  reused below.
- `src/no-certification-claims.spec.ts` walks exactly three surfaces: `src/**/*.ts` (excluding
  `*.spec.ts`) at the **repo root**, `README.md`, `ARCHITECTURE.md`. It does **not** cover
  `backend/src/**`, `leaderboard/**`, or any new top-level directory. This is a real, pre-existing
  coverage gap, not something this design introduces — flagged explicitly in Plan-vs-Code Gaps
  below and closed as Phase 0 of the plan, because this design is about to add a second backend
  module (`backend/src/accreditation/`) sitting immediately next to the existing, unguarded
  `backend/src/submissions/`.
- `backend/src/accounts/accounts.service.ts` and `backend/src/signing-keys/signing-keys.service.ts`
  establish the exact, already-hardened pattern this design reuses for a second identity class:
  `AccountsService.register` issues a raw API key once, persists only its SHA-256 hash;
  `SigningKeysService.register`/`.revoke` issue/revoke Ed25519 public keys scoped to an account,
  with `.revoke` using a single scoped `WHERE keyId AND accountId` update so a wrong-account
  `keyId` and a nonexistent `keyId` are indistinguishable (same discipline documented in
  `docs/decisions/2026-08-14-verified-tier-signing-key-trust-boundary-decision.md`, written after
  that exact indistinguishability property was *not* initially present for the *account-binding*
  case on the verification side — a CRITICAL bug this design must not repeat for the new
  accreditor identity).
- `backend/src/signing-keys/signing-keys.controller.ts:22-23` is
  `@Controller('accounts/:accountId/signing-keys') @UseGuards(ApiKeyGuard)`, plus an explicit
  `req.account?.id !== accountId` tenant-isolation check inside each handler
  (`signing-keys.controller.ts:36,50`) before `SigningKeysService` is ever called. `ApiKeyGuard`
  (`backend/src/auth/api-key.guard.ts:5,22`) is hardcoded to the `Account` entity via
  `@InjectRepository(Account)` — it hashes the bearer token and looks it up in `accounts`
  specifically, so it **cannot** be reused as-is to authenticate a second, separate `accreditors`
  table. Confirmed by direct read of both files (fresh-review finding, fixed here — see Components
  and Plan-vs-Code Gaps below): the original draft of this design mirrored the controller and
  service shapes but omitted the guard, which would have left the new
  `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` routes completely unauthenticated.
- `docs/plans/2026-08-19-evidence-package-plan.md` Durable Decision 6 chose a **separate**
  `SubmissionEvidenceService` over extending `SubmissionsService`, specifically to avoid touching
  8+ existing constructor call sites for an unrelated read path. The same reasoning applies here:
  a new `accreditation` module must not be folded into `submissions`.
- `src/types.ts`'s `CheckResult` (`{ id, dimension, title, points, earned, passed, evidence,
  remediation, docsUrl }`) and `src/framework-mappings.ts`'s `FRAMEWORK_MAPPINGS` (per-dimension,
  not per-check, `{ nistFunctions: NistAiRmfFunction[], owaspIds: string[] }`) are the only
  existing structured link between a check's pass/fail result and a framework requirement. Before
  the evidence-package work shipped `checks[]` on a submission, only dimension-level percentages
  existed publicly — there was no way to ask "which *specific* NIST function or OWASP category has
  zero passing evidence" from a submission alone. **This is why the evidence-package work is a
  hard prerequisite, not just helpful context**: the accreditation criteria this design proposes
  (below) are only computable because `checks[]` now exists on a signed submission.
- `GET /submissions/:id/evidence` (`backend/src/submissions/submission-evidence.service.ts`)
  already returns exactly what an accreditor needs as input — `checks`, `frameworkMapping`,
  `signature`, `keyId`, `publicKey` — with the private-repo visibility model already enforced.
  Nothing about the evidence surface needs to change for this design.

## Plan-vs-Code Gaps

| Current code / behavior | Planned change | Gap / risk | Plan response |
|--------------------------|-----------------|------------|----------------|
| `no-certification-claims.spec.ts` walks only repo-root `src/**/*.ts` (non-spec), `README.md`, `ARCHITECTURE.md` | Two new backend/CLI surfaces are added immediately adjacent to today's unguarded `backend/src/**` | `backend/src/**` has zero certification-language coverage today, independent of this plan; adding a second identity/signing module there without first closing that gap would compound an existing blind spot | Phase 0 adds `backend/src/no-certification-claims.spec.ts` before any accreditation code lands (sequenced first in the Phase Dependency Map) |
| `submissions`/`accounts`/`signing-keys` are the only existing identity + signed-claim pattern; `SubmissionsService`/`SigningKeysService` are already-hardened after 2 real CRITICAL bugs (2026-08-14 decision) | A second, structurally similar identity class (`accreditors`/`accreditor_signing_keys`) is introduced, reusing the same shape | Naively bolting a role flag onto `accounts`/`signing_keys` would force every existing call site and guard on an already-twice-hardened surface to reason about a second identity type, reopening blast radius on code that has already had 2 CRITICAL bugs found and fixed | Durable Decision 2: fully separate tables/services, never a role flag; Durable Decision 3 commits the account-binding check as a Task 2.1 golden-path test from the start, not a later remediation |
| `GET /submissions/:id/evidence` and the CLI's `verify-package` are the only existing "fetch evidence over network, verify client-side" precedent; that precedent needed 5 remediation cycles to fully harden against malformed/adversarial responses | `accreditor verify-accreditation` repeats the same fetch-and-verify shape | Naively re-implementing the fetch/verify path without applying the already-known guard checklist would very likely reintroduce the same 5 bug classes | Task 4.2 applies every guard from `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md` as first-class test cases up front |
| `ARCHITECTURE.md`'s "Determinism/safety guarantees" section states zero network calls as a scanner-wide guarantee, with `keygen`/`submit`/`verify-package` as the only existing named exceptions | A new package (`accreditor/`) makes network calls (fetch evidence, submit records) | A verdict-computing feature could easily be read as "another exception to the core tenet" if not explicitly scoped | Explicitly stated in "Who Issues The Verdict" above: the guarantee governs *scanning*, remains fully intact; the new network call follows the exact established CLI-subcommand-exception precedent, not a new kind of exception, and is isolated to a package that never scans a filesystem |
| Only dimension-level `frameworkMapping` percentages existed before the evidence-package work shipped `checks[]` | This design's coverage-completeness criterion requires per-check pass/fail | Without `checks[]`, this design's whole criterion (function/id coverage completeness) would be uncomputable | Evidence-package plan is a stated hard Prerequisite; Durable Decision 7 fails loud rather than silently degrading when `checks[]` is absent on a given submission |
| `ApiKeyGuard` (`backend/src/auth/api-key.guard.ts:5,22`) is hardcoded to `@InjectRepository(Account)` — it can only authenticate against the `accounts` table | A second identity class (`accreditors`) needs the exact same bearer-token-hash-and-lookup + tenant-isolation discipline `SigningKeysController` already has | `ApiKeyGuard` cannot be reused as-is; a naive mirror of `SigningKeysController` without also creating a parallel guard would leave `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` completely unauthenticated, letting anyone register their own public key against any victim `accreditorId` and defeating Durable Decision 3 at registration time even though it correctly pre-empts the verification-time version of the bug | Plan Task 1.2 adds a new `AccreditorApiKeyGuard` (`backend/src/accreditation/auth/accreditor-api-key.guard.ts`), byte-for-byte structurally identical to `ApiKeyGuard` but scoped to `Accreditor`/`accreditors`, wired into `accreditors.controller.ts`'s signing-key routes with the same `req.accreditor?.id !== accreditorId` tenant-isolation check |
| `POST /submissions` (`backend/src/submissions/submissions.controller.ts:35`) is the only write endpoint in this codebase guarded by `ThrottlerGuard`, backed by a dedicated `backend/test/e2e/submissions-rate-limit.e2e-spec.ts`; `POST /accounts` and `POST/DELETE /accounts/:id/signing-keys` are, by contrast, unthrottled today | Two new public write endpoints are added: `POST /accreditors` (anonymous registration) and `POST /submissions/:id/accreditations` (requires a valid, already-registered accreditor signing key) | Leaving throttling unaddressed for either would be a silent, unexamined asymmetry rather than a deliberate choice | See "Throttling Posture For New Endpoints" below: `POST /accreditors` is exempted with the same justification the codebase already applies to `POST /accounts` (anonymous registration is not currently a throttled shape here); `POST /submissions/:id/accreditations` gets the same `ThrottlerGuard` treatment as `POST /submissions` because it shares that endpoint's risk shape (repeated, IP-originated, unauthenticated-by-header writes into a growing table referencing arbitrary existing submission ids) |

## Assumption Ledger

**Proven by code** (directly verified against the files read for this design):
- `no-certification-claims.spec.ts`'s exact regex and its exact three-surface file walk
  (`src/**/*.ts` non-spec at repo root, `README.md`, `ARCHITECTURE.md`) — confirmed by reading the
  spec file itself; `backend/src` is provably outside its walk because `ROOT` resolves to the repo
  root and the walk is `path.join(ROOT, 'src')`.
- `AccountsService.register` and `SigningKeysService.register`/`.revoke`'s exact shape (raw-key-once
  + SHA-256-hash-persisted; single scoped `WHERE keyId AND accountId` update) — read directly from
  `backend/src/accounts/accounts.service.ts` and `backend/src/signing-keys/signing-keys.service.ts`.
- `Report.checks: CheckResult[]` and `FRAMEWORK_MAPPINGS`'s per-dimension (not per-check) shape —
  read directly from `src/types.ts` and `src/framework-mappings.ts`.
- The 2026-08-14 CRITICAL bug's exact mechanism (missing accreditor/account binding on signature
  verification) and its fix (read-only account resolution) — read directly from
  `docs/decisions/2026-08-14-verified-tier-signing-key-trust-boundary-decision.md`.
- The evidence-package plan's Durable Decision 6 rationale (separate service to avoid touching 8+
  existing constructor call sites) — read directly from
  `docs/plans/2026-08-19-evidence-package-plan.md`.
- `GET /submissions/:id/evidence`'s existing response shape (`checks`, `frameworkMapping`,
  `signature`, `keyId`, `publicKey`, private-repo visibility model) — read directly from
  `backend/src/submissions/submission-evidence.service.ts` and `backend/README.md`.

**Inferred** (reasonable given the above, not independently re-verified against a running system):
- That the `nist-owasp-baseline-v1` coverage-completeness criterion (as opposed to a numeric score
  threshold) is the right first profile — a reasoned design choice grounded in what the crosswalk
  actually represents, not something the codebase itself dictates. Stated explicitly as the chosen
  approach with rejected alternatives, not hidden as fact.
- That `Testcontainers`/migration-array wiring for a new table follows the exact same 14-file
  mechanical pattern the evidence-package plan's Task 2.2 already used — inferred from that task's
  documented pattern, not independently re-confirmed against every one of those 14 files' current
  line numbers (which will have shifted since that plan's authoring).

**Needs user confirmation** (explicitly not silently assumed):
- The exact package/organization name for `accreditor/` (`agentic-accreditation-reference` is
  proposed, not finalized) — cosmetic, tracked as a Recommended Default in the final handoff, not
  blocking BUILD start.
- Whether a real external accrediting body is ever expected to actually adopt this reference
  implementation, or whether it stays permanently a self-hosted demonstration — does not change any
  phase's scope or acceptance criteria, but affects how much investment in Phase 6 documentation
  polish is warranted; deferred to whoever sponsors BUILD.

## Requirements Snapshot

- Define what an accredited pass/fail verdict means: explicit criteria, a stated scope
  (whole-submission, evaluated against a named/versioned profile), and thresholds tied to the
  existing NIST/OWASP crosswalk rather than an arbitrary score cutoff.
- Decide who computes/issues the verdict, with an explicit recommendation and tradeoffs, given
  the zero-network/zero-LLM/read-only-fs tenet.
- Reconcile explicitly with `no-certification-claims.spec.ts` — state exactly whether/how it
  changes.
- Build on the shipped evidence-package infra (keygen/submit/verify-package) and the backend's
  trust tiers (basic/verified/public/private) rather than duplicating them.
- Produce a phased plan with acceptance criteria suitable for a future BUILD workflow.

## Constraints

- `harnesslens`'s own scanner (`src/**`, the CLI's `scan`/audit path) must remain 100%
  network-free, LLM-free, and read-only against the target repo. No exception.
- `no-certification-claims.spec.ts`'s existing regex and existing three-surface file walk
  (`src/**/*.ts` non-spec at repo root, `README.md`, `ARCHITECTURE.md`) must not be loosened.
- Any new identity/signing surface must follow the account-binding discipline documented in the
  2026-08-14 trust-boundary decision — a signing key must be bound to (and re-checked against) the
  specific accreditor identity it claims to belong to, not just "any registered key."
- CLI additions in this design's own new package must preserve the zero-runtime-dependency
  convention already established for the `harnesslens` CLI (`node:crypto`, `fetch`, no new npm
  deps) — same constraint, new package.
- Must not modify `backend/src/submissions/**`'s existing behavior or schema beyond what Phase 0
  adds defensively (guardrail parity only, no functional change).

## Out of Scope

- Onboarding or integrating with any actual external, legally-recognized accrediting body — this
  scopes and ships a **reference implementation** of the mechanics only, explicitly and repeatedly
  disclaimed as non-official.
- A public web UI for browsing accreditation records.
- Any accreditation profile beyond the single v1 NIST-AI-RMF-function-coverage +
  OWASP-Agentic-Top-10-category-coverage baseline defined below (future profiles are an explicit,
  additive extension point, not built here).
- Automatic re-evaluation when a repo's evidence changes (accreditation is issued against one
  immutable submission; a new scan needs a new submission and a new accreditation run — no
  polling/webhook mechanism).
- OS-keychain or CI-secret-manager storage for the accreditor's own signing key — local file
  storage only, mirroring the CLI's existing `keygen` precedent.

## What A Real Accredited Pass/Fail Verdict Means Here

**Scope: whole-submission**, evaluated against one named, versioned **accreditation profile** —
not per-check (a single check passing/failing is not independently "accreditable") and not a
restatement of the existing per-dimension percentage (that already exists and is not new). A
profile is a whole different axis from the L0–L4 maturity ladder: the ladder asks "how much of
this repo's own scored surface passed," a profile asks "does the *framework crosswalk itself* have
any complete blind spot," which is the question an actual NIST-AI-RMF/OWASP-Agentic-Top-10-based
accreditation would ask.

**v1 profile — `nist-owasp-baseline-v1`** (ships as a versioned, immutable JSON/TS document under
the new `accreditor/` package, not fetched over the network, not editable per-evaluation):

For a submission's `checks[]` (per-check pass/fail) and the crosswalk in
`src/framework-mappings.ts` (per-dimension → NIST functions + OWASP ASI ids):

1. For each of the 4 NIST AI RMF functions (Govern, Map, Measure, Manage): **covered** iff at
   least one dimension mapped to that function (via `FRAMEWORK_MAPPINGS[dimension].nistFunctions`)
   has at least one **passing** check in the submission's `checks[]`.
2. For each OWASP Agentic AI Top 10 id (ASI01–ASI10) that appears anywhere in the crosswalk for a
   dimension present in the submission: **at-risk** iff every dimension mapped to that id has
   **zero** passing checks in the submission (i.e. that entire risk category has no addressed
   evidence at all — a complete blind spot, not merely a low score).
3. **Verdict: PASS** iff all 4 NIST functions are covered **and** zero OWASP ids are at-risk.
   **FAIL** otherwise.
4. The verdict is always returned with a full **breakdown** — which specific check ids satisfied
   or left unsatisfied each requirement — so the verdict is auditable, never a black box. This
   granularity is only possible because of the per-check evidence the evidence-package work
   shipped; a dimension-percentage-only rollup could not support it.

This is deliberately a **coverage-completeness** criterion, not an arbitrary score threshold
(e.g. "score ≥ 80%") — it ties directly to the actual meaning of "mapped to NIST/OWASP," and
avoids inventing an unjustified cutoff number. Future profiles (out of scope here) could define
stricter criteria (e.g. minimum passing-check counts per function, weighted severity); v1
intentionally ships the simplest defensible criterion: no complete blind spot.

## Who Issues The Verdict — Recommendation

**Recommendation: a separate accreditor role, never `harnesslens` itself.** Concretely: a new,
distinctly-branded reference-implementation package (`accreditor/`, proposed name
`agentic-accreditation-reference` — deliberately genuinely unbranded, not prefixed with
`harnesslens` at all, unlike an earlier draft of this name (`harnesslens-accreditor-reference`)
that literally contained the `harnesslens-` prefix it claimed to avoid and would have read as
`harnesslens`-branded sitting next to this repo's own `@ai-craft/harnesslens` /
`@ai-craft/harnesslens-backend` package names — corrected here per fresh review)
that:

- Consumes only the already-public `GET /submissions/:id/evidence` contract — no coupling to the
  CLI's scan internals, no filesystem access to the target repo at all.
- Computes the verdict via a **pure, deterministic function** (`evaluateProfile`, zero I/O, zero
  LLM calls) — the same "deterministic, auditable, no LLM" spirit as `computeLevel`
  (`src/level-requirements.ts`), just operating on fetched evidence instead of a scanned
  filesystem.
- Issues its own **separately-signed** accreditation record, using its own Ed25519 identity
  (a new `accreditors`/`accreditor_signing_keys` pair in the backend, structurally identical to
  but never reusing `accounts`/`signing_keys`) — distinct from the repo owner's own submission
  signing key. This is what makes it a genuine second-party attestation rather than the submitter
  grading their own homework: the evidence is signed by the repo owner; the verdict is signed by a
  different key, and a caller can check both signatures independently.
- Ships with explicit, repeated, machine-enforced (via a new guardrail spec, see below) disclaimer
  copy: running this reference implementation under any key — including a
  `harnesslens`-maintainer-controlled one — is *not* an official accreditation; it demonstrates
  that the mechanics are real and machine-checkable. An actual accreditation requires an
  independent legal/organizational body operating its own instance with its own key.

### Why not `harnesslens` itself

1. **Guardrail conflict, not just file-scope evasion.** `no-certification-claims.spec.ts` exists
   specifically so `harnesslens`'s own scanner/CLI/docs never assert a compliance verdict. Even
   though the spec's literal file walk does not cover a hypothetical new top-level directory, using
   that as a loophole to let `harnesslens` compute its own verdict would violate the guardrail's
   *intent*, not just risk tripping its regex — this is explicitly what the task instructions
   forbid ("do not silently ignore or route around this spec"). The recommendation below keeps the
   letter *and* the intent intact by keeping harnesslens itself entirely out of verdict computation.
2. **Self-certification is not real accreditation.** Every real-world accreditation model (ISO,
   SOC2, etc.) requires the certifying body be independent of the certified entity — this is not a
   stylistic choice, it is the property that makes a pass/fail verdict mean anything. A verdict
   computed by the same code/maintainers that produced the evidence has an unavoidable conflict of
   interest.
3. **Determinism-guarantee tension is real but scoped correctly this way.** The zero-network
   guarantee explicitly governs *scanning*. An accreditor evaluating already-fetched evidence is
   not scanning anything — it never touches a target repo's filesystem. It does make a network call
   (to fetch the evidence, exactly like `verify-package` already does), which is consistent with
   the already-established CLI-subcommand-is-an-explicit-exception precedent, not a new kind of
   exception. If accreditation lived inside `harnesslens`'s own scan path instead, *that* would be
   the guarantee-breaking version — this design deliberately avoids that shape.

### Alternatives Considered

- **Alternative 1 — `harnesslens` computes its own pass/fail verdict** (e.g. a new `--accredit`
  scan flag). *Drawback:* directly contradicts the guardrail's intent and the just-shipped
  evidence-package boundary ("harnesslens itself still computes no pass/fail accreditation verdict
  of its own"); merges evidence-producer and verdict-issuer into one entity (self-grading);
  would need either a guardrail-regex change to a spec whose entire job is preventing exactly this,
  or a scope-evasion that this design explicitly rejects as unsafe. **Rejected.**
- **Alternative 2 — publish the profile as a document only, no runnable evaluator.** External
  bodies would implement their own evaluation logic against the existing public evidence endpoint;
  zero new code in this repo. *Drawback:* the roadmap item asks to "design and scope a formal...
  certification **mechanism**," not just a written spec; without a reference implementation there
  is no proof the criteria are actually unambiguous/machine-checkable (nothing dogfoods the
  profile against real evidence), and no example for a future real accreditor to build from.
  **Rejected** as insufficient for this roadmap item's stated ask, though it remains a legitimate
  fallback if a future HITL checkpoint decides to stop after Phase 0.
- **Alternative 3 (recommended) — separate `accreditor/` reference package + new backend
  `accreditation` module**, as scoped above. *Drawback:* real implementation cost (a second
  Ed25519 identity class, a second signed-record type, a new guardrail spec to maintain) versus
  Alternative 2's near-zero cost; carries the same class of security risk (signing-key/account
  binding) that has already produced two real CRITICAL bugs once in this codebase's history for
  the *first* signing-key surface — mitigated by explicitly reusing that surface's now-hardened
  pattern and by keeping the same HITL checkpoint discipline for the new identity/signing phases
  (see the Plan doc's Phase Autonomy Classification).

## Reconciling With `no-certification-claims.spec.ts`

**The spec is not modified.** Zero lines changed in `src/no-certification-claims.spec.ts`, its
regex, or its three-surface file walk. Its job — "the `harnesslens` scanner/CLI/docs never claim
certification" — does not change, because nothing in this design touches `src/` (repo root),
`README.md`, or `ARCHITECTURE.md`'s prose in a way that would introduce certification language
into `harnesslens`'s own voice. (`ARCHITECTURE.md`'s Future-direction section gets a factual
status update, same as every other roadmap item's incremental status notes already do — no
certification claim, just narration of what was scoped.)

Instead, the new `accreditor/` package — where "PASS"/"FAIL"/"accredited" language is legitimately
its whole purpose — gets its **own, additive, narrower-scoped guardrail** rather than an amendment
to the existing one:

- `accreditor/src/no-leaked-certification-claims.spec.ts` (new file, new package) asserts the
  **inverse** contract: certification/accreditation language is confined to the verdict-rendering
  module(s) of `accreditor/` and never leaks into `src/**`, `backend/src/submissions/**`,
  `backend/src/query/**`, `README.md`, or `ARCHITECTURE.md` — i.e. it re-runs the *existing*
  forbidden-phrase regex against those already-guarded surfaces from `accreditor/`'s own test
  suite too, as a cross-package regression guard against some future shared import or copy-paste
  accidentally carrying certification language back into `harnesslens`'s own voice.
- `accreditor/README.md` and all CLI help text carry an explicit, tested disclaimer (asserted by
  the same spec via a required-substring check, not just prose convention) that this is a
  reference implementation, not an official accrediting body.
- Separately, and independent of this reconciliation: `backend/src/**` is currently **not**
  covered by any guardrail spec at all (a pre-existing gap, confirmed above). Phase 0 closes this
  by adding `backend/src/no-certification-claims.spec.ts`, scoped identically to the existing
  root spec, covering all of `backend/src/**/*.ts` (non-spec) **except** the new
  `backend/src/accreditation/**` module once it exists (that module legitimately stores/returns a
  `verdict` field it did not invent the wording for — it stores whatever the accreditor computed;
  its copy is still constrained by `accreditor/`'s own guardrail on the client side, not the
  backend's storage layer, which never renders prose).

This means: **two independent guardrails**, each unmodified once established — the existing one
keeps proving `harnesslens` never certifies anything; a new one proves the new accreditor package
never leaks its certification language back into `harnesslens`'s own surfaces, and is honest about
its own non-official status.

## Architecture

```
 Repo owner (existing, unchanged)              Backend (existing + 2 new modules)
 ──────────────────────────────                ──────────────────────────────────
 harnesslens scan → Report                      POST /submissions (unchanged)
 harnesslens submit --sign  ─────────────────►  GET /submissions/:id/evidence (unchanged)
                                                            │
                                                            │ evidence (checks[], frameworkMapping,
                                                            │ signature, keyId, publicKey)
                                                            ▼
 Accreditor (new, separate package: accreditor/)
 ──────────────────────────────────────────────
 accreditor evaluate <submission-id>
   → fetch evidence (network, like verify-package)
   → evaluateProfile(evidence, nist-owasp-baseline-v1)   [pure, deterministic, no LLM]
   → prints PASS/FAIL + breakdown
   → --submit --accreditor-key-id <uuid>: builds canonical payload, signs with the
     accreditor's OWN local Ed25519 key (separate from the repo owner's submission key)
        │
        ▼
 POST /submissions/:id/accreditations (new backend module: backend/src/accreditation/)
   → server rebuilds canonical payload itself, verifies signature against a registered,
     non-revoked accreditor signing key bound to the claimed accreditorId (same discipline
     as the 2026-08-14 trust-boundary decision)
   → stores Accreditation row (submissionId, profileId, profileVersion, verdict, breakdown,
     accreditorId, keyId, signature, issuedAt)
        │
        ▼
 GET /accreditations/:id, GET /submissions/:id/accreditations (new, read-only, same
   private-repo visibility model as GET /submissions/:id/evidence)
        │
        ▼
 accreditor verify-accreditation <accreditation-id>
   → fetches the record, rebuilds the canonical payload locally, verifies the signature
     independently — never trusts the backend's own stored verdict field, exactly like
     verify-package never trusts the backend's own `verified` boolean
```

## Components

- `accreditor/package.json` — new, standalone npm package (own name, own
  `"dependencies": {}` convention, no workspace link to `harnesslens`'s own `package.json`, same
  as the CLI/backend split precedent).
- `accreditor/src/profiles/nist-owasp-baseline-v1.ts` — the versioned profile definition (pure
  data: which NIST functions / OWASP ids must be covered, criteria described above).
- `accreditor/src/evaluate.ts` — `evaluateProfile(evidence, profile): { verdict, breakdown }`,
  pure function, unit-testable with plain assertions.
- `accreditor/src/canonical-accreditation-payload.ts` — mirrors
  `backend/src/signing/canonical-payload.ts`'s discipline for a new
  `AccreditationCanonicalFields` shape (`submissionId, profileId, profileVersion, verdict,
  breakdown, issuedAt`, fixed field order).
- `accreditor/src/keys.ts` — Ed25519 keygen/local storage for the accreditor's own identity,
  structurally identical to (but a separate file/package from) `src/keys.ts`.
- `accreditor/src/cli.ts` — `evaluate`, `verify-accreditation`, `keygen` subcommands.
- `accreditor/src/no-leaked-certification-claims.spec.ts` — the new, additive guardrail described
  above.
- `backend/src/accreditation/entities/accreditor.entity.ts`,
  `.../entities/accreditor-signing-key.entity.ts`, `.../entities/accreditation.entity.ts` — new
  entities, mirroring `Account`/`SigningKey`'s existing shape.
- `backend/src/accreditation/accreditors.service.ts` — mirrors `AccountsService` exactly
  (raw-key-once, SHA-256-hash-persisted).
- `backend/src/accreditation/accreditor-signing-keys.service.ts` — mirrors `SigningKeysService`
  exactly (register/revoke, scoped `WHERE keyId AND accreditorId`).
- `backend/src/accreditation/auth/accreditor-api-key.guard.ts` — **new** (fresh-review BLOCKING
  fix), mirrors `ApiKeyGuard`'s exact shape (bearer-token SHA-256 hash lookup, attaches
  `request.accreditor`) but injects the `Accreditor` repository instead of `Account` — `ApiKeyGuard`
  is hardcoded to `Account` and cannot be reused for a second identity class. Applied via
  `@UseGuards(AccreditorApiKeyGuard)` at the method level to `accreditors.controller.ts`'s
  signing-key create/revoke handlers only (`POST /accreditors` registration itself stays
  unauthenticated, mirroring `AccountsController`); each guarded handler also re-checks
  `req.accreditor?.id !== accreditorId` before calling the service, mirroring
  `SigningKeysController`'s tenant-isolation check line-for-line.
- `backend/src/accreditation/accreditations.service.ts` — the new write path: rebuilds the
  canonical payload server-side, verifies the accreditor-key-to-accreditorId binding (the exact
  property whose absence caused the 2026-08-14 CRITICAL bug for submissions — this design commits
  up front to including it from the start, not discovering it in a remediation cycle), persists.
- `backend/src/accreditation/accreditation-evidence.service.ts` — the new read path, mirrors
  `SubmissionEvidenceService` (null-not-throw, UUID pre-check, private-repo visibility check via
  the referenced submission's repo).
- `backend/src/accreditation/accreditation.controller.ts` — routes.
- `backend/src/no-certification-claims.spec.ts` — new, Phase 0, mirrors the root spec, scoped to
  `backend/src/**` excluding `backend/src/accreditation/**`.

## Data Flow

1. Repo owner already has a signed submission (existing flow, unchanged).
2. An accreditor (in v1, whoever runs the reference implementation — see disclaimers above) first
   registers via `POST /accreditors` (anonymous, mirrors `POST /accounts`) to obtain a raw
   accreditor API key (returned once, only its hash persisted). It then runs `accreditor keygen`
   once and registers the printed Ed25519 public key via `POST /accreditors/:id/signing-keys` (new,
   mirrors the existing `POST /accounts/:id/signing-keys`), authenticating that call with
   `Authorization: Bearer <accreditor api key>` — enforced by the new `AccreditorApiKeyGuard` plus a
   tenant-isolation check that the authenticated accreditor's id matches the `:accreditorId` route
   param, exactly like `SigningKeysController` already does for accounts. Without this step, anyone
   could register a public key against another accreditor's id and defeat the account-binding check
   in step 5 below, because that check only verifies the key belongs to *some* registered
   accreditor matching the claimed id — not that the *registration itself* was authorized.
3. `accreditor evaluate <submission-id> --api-url <url>` fetches
   `GET /submissions/:id/evidence`, runs `evaluateProfile` locally (pure, no network, no LLM
   beyond the one fetch), prints the verdict + breakdown.
4. `accreditor evaluate <submission-id> --submit --accreditor-key-id <uuid>` additionally builds
   the accreditation canonical payload, signs it locally, and `POST`s it to
   `/submissions/:id/accreditations`.
5. The backend independently reconstructs the canonical payload from validated DTO fields (never
   trusts a client-supplied canonical string — same discipline as `POST /submissions`), verifies
   the Ed25519 signature against a registered, non-revoked accreditor signing key **bound to the
   accreditorId the client claims**, and persists the record only on success.
6. Anyone can `GET /submissions/:id/accreditations` or `GET /accreditations/:id`, or run
   `accreditor verify-accreditation <id>` to independently confirm the signature holds without
   trusting the backend's own stored `verdict`.

## Error Handling

- A submission with no `checks[]` at all (basic self-report with no per-check evidence, or a
  verified submission that never opted into evidence-package granularity) cannot be evaluated —
  `evaluateProfile` (and the CLI wrapping it) fails loud with an explicit "no per-check evidence to
  evaluate" reason, never silently treats "no evidence" as either PASS or FAIL.
- An accreditation-record signature is rejected outright (never partially accepted, never
  downgraded to "unsigned") when: the accreditor key doesn't exist, is revoked, or belongs to a
  different `accreditorId` than the one claimed — the exact bug class from the 2026-08-14 decision,
  closed here from the first implementation rather than found in a remediation cycle.
- `GET /accreditations/:id` / `GET /submissions/:id/accreditations` for an unknown id, a
  malformed (non-UUID) id, and a private repo's accreditation viewed by a non-owning caller all
  return an identical 404 — same indistinguishability discipline as the evidence endpoint.
- `accreditor verify-accreditation` never trusts the fetched `verdict` field directly — it always
  recomputes the signature check client-side, and treats every malformed/adversarial server
  response shape (null body, array body, missing fields, non-base64 `publicKey`) as a structured
  `{ valid: false, reason }`, never a crash and never a false "valid: true" — this is a direct,
  explicit reuse of the checklist already written down in
  `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md`, to avoid
  rediscovering the same five bug classes a second time.
- Revoking an accreditor's signing key is not retroactive: already-issued accreditation records
  keep their originally-stored signature/payload/publicKey — identical policy to submission
  signing-key revocation, for consistency.
- `POST/DELETE /accreditors/:id/signing-keys(/:keyId)` without a valid `Authorization: Bearer`
  header matching a registered accreditor's key hash return 401 (`AccreditorApiKeyGuard`), before
  `AccreditorSigningKeysService` is ever called. A request authenticated as one accreditor but
  targeting a different `:accreditorId` route param returns 403 (the same tenant-isolation check
  `SigningKeysController` already applies), also before the service is called. `POST /accreditors`
  itself is intentionally unauthenticated — registration has no prior identity to authenticate
  against, mirroring `POST /accounts`.

### Throttling Posture For New Endpoints

`POST /submissions` is this codebase's only existing `ThrottlerGuard`-guarded write endpoint today
(`backend/src/submissions/submissions.controller.ts:35`), specifically because it is fully
anonymous and auto-provisions `accounts`/`repos` rows on every call — an unauthenticated,
low-barrier-to-entry write path. `POST /accounts` and `POST/DELETE /accounts/:id/signing-keys` are,
by contrast, unthrottled in this codebase today: registration and key management require nothing
more than a request, but they don't auto-provision unbounded new rows tied to arbitrary external
input the way submission ingestion does, and this design does not change that existing posture.

Applying that same distinction to the two new public write endpoints, deliberately rather than by
omission:
- **`POST /accreditors` (registration): unthrottled**, exactly like `POST /accounts` — same shape,
  same existing precedent, no new asymmetry introduced.
- **`POST /submissions/:id/accreditations`: throttled with `ThrottlerGuard`**, the same guard and
  the same app-wide `SUBMIT_RATE_LIMIT_PER_MIN`-configured default throttler `POST /submissions`
  already uses (`backend/src/app.module.ts`'s single `ThrottlerModule.forRootAsync` bucket, tracked
  per-IP). This endpoint is not anonymous in the sense of "no identity at all" — a caller must
  already hold a valid, non-revoked, correctly-bound accreditor signing key to produce an acceptable
  signature — but it is still an unauthenticated-by-header HTTP endpoint that anyone possessing a
  valid `keyId` + signature can call repeatedly to write unbounded rows into the `accreditations`
  table referencing arbitrary existing submission ids, which is the same abuse shape
  `POST /submissions`'s throttle exists to bound. Reusing the same shared per-IP bucket as
  `POST /submissions` (rather than inventing a second env-configured limit) keeps this a mechanical,
  low-risk change rather than a new tunable to reason about; Plan Task 2.4 adds the guard and a
  `backend/test/e2e/accreditations-rate-limit.e2e-spec.ts` mirroring
  `submissions-rate-limit.e2e-spec.ts`'s structure and its "429 without an audited side effect"
  assertion.

## Testing Strategy

- `accreditor/src/evaluate.spec.ts`: pure unit tests for `evaluateProfile` — golden-path PASS,
  golden-path FAIL (each of the two failure conditions — an uncovered NIST function, an at-risk
  OWASP id — tested independently), and a sensitivity test proving a single check's pass/fail flip
  changes the verdict when it's the one satisfying/breaking coverage.
- `accreditor/src/canonical-accreditation-payload.spec.ts`: golden-string regression test, mirrors
  `canonical-payload.spec.ts`'s style.
- `accreditor/src/no-leaked-certification-claims.spec.ts`: asserts certification language is
  present only in the intended verdict-rendering surface(s) and absent from every guarded surface
  in this repo (`src/**`, `backend/src/submissions/**`, `backend/src/query/**`, `README.md`,
  `ARCHITECTURE.md`).
- `backend/src/no-certification-claims.spec.ts` (Phase 0, new): mirrors the root spec exactly,
  scoped to `backend/src/**` excluding `backend/src/accreditation/**`.
- `backend/src/accreditation/*.service.spec.ts`: account-binding rejection tests (the CRITICAL-bug
  class explicitly pre-empted), revoked-key rejection, tamper-evidence (altering `breakdown` after
  signing invalidates the signature), null-not-throw for malformed/unknown/private-not-owned ids.
- `backend/src/accreditation/auth/accreditor-api-key.guard.spec.ts`: mirrors
  `backend/src/auth/api-key.guard.spec.ts` exactly (missing header rejected without a repo lookup,
  unmatched hash rejected, matching hash attaches `request.accreditor`) — proves the new guard
  actually authenticates against `accreditors`, not `accounts`.
- `backend/test/e2e/accreditations-rate-limit.e2e-spec.ts`: mirrors
  `backend/test/e2e/submissions-rate-limit.e2e-spec.ts` — returns 429 after exceeding the shared
  `SUBMIT_RATE_LIMIT_PER_MIN` budget from one IP, and never writes an accreditation row on the 429
  itself.
- `accreditor/src/cli.spec.ts`: malformed-server-response guard tests, mirroring
  `verify-package.spec.ts`'s five already-discovered cases directly (network failure, unsigned
  record, missing required field, malformed `publicKey`, JSON-array body).
- Integration (Testcontainers Postgres): new `accreditation` migration/schema assertion, full
  `POST → GET` round trip, private-repo visibility parity test.
- Manual end-to-end: `accreditor evaluate <id> --submit` against a real running `backend/` compose
  stack, then `accreditor verify-accreditation <id>` against the same stack — proves the two
  independently-maintained canonical-payload implementations (backend + `accreditor/`) genuinely
  agree, the same proof shape Phase 6 of the evidence-package plan used for `harnesslens`'s own
  CLI.

## Questions Resolved

- Q: What does "a real accredited pass/fail verdict" mean here?
  A: A whole-submission PASS/FAIL against a named, versioned profile
  (`nist-owasp-baseline-v1`) checking framework-coverage completeness (no NIST function
  completely uncovered, no OWASP category completely at-risk) — not a restated score threshold.
- Q: Who issues it — `harnesslens` or a third party?
  A: A separate accreditor role/package (`accreditor/`), never `harnesslens` itself. See
  "Who Issues The Verdict" above for the full reasoning and rejected alternatives.
- Q: Does this change `no-certification-claims.spec.ts`?
  A: No — zero lines changed. The new package gets its own, additive, inverse-direction guardrail
  instead.
- Q: Does this touch the scanner's zero-network/zero-LLM/read-only-filesystem guarantee?
  A: No — the guarantee governs scanning specifically and is untouched. The new package makes a
  network call to fetch already-produced evidence, following the exact precedent
  `keygen`/`submit`/`verify-package` already established as an explicit, opt-in exception; it
  never scans a filesystem and never calls an LLM.
- Q: Does this duplicate the backend's trust-tier model?
  A: No — accreditation is a new, orthogonal concept (a signed record referencing a submission)
  that respects but does not modify the existing submission trust tier (basic/verified) or repo
  visibility tier (public/private) axes.
- Q: Is a reference implementation actually necessary, or would a written profile spec suffice?
  A: A reference implementation is necessary to prove the profile's criteria are genuinely
  machine-checkable and unambiguous, and to give a future real accreditor a working starting
  point — see Alternative 2 (rejected) above.
