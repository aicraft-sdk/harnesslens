# Architecture

How `harnesslens` turns a repository on disk into a maturity report, and how to
extend it without forking.

## The pipeline

```
repo root
  │
  ▼
createScanContext(root)          src/scan.ts
  → walks the filesystem (skipping .git, node_modules, dist, etc., capped at
    MAX_DEPTH/MAX_FILES/MAX_READ_BYTES) into a ScanContext: { files, has(),
    read(), matching() }. Checks never touch the filesystem directly — they
    only see this context.
  │
  ▼
composeRegistry({ packs, checkOverrides, extraDimensions })   src/registry.ts
  → flattens one or more CheckPacks (each a { id, checks: Check[],
    dimensions? }) into a single ComposedRegistry: { checks, dimensions }.
    Duplicate check ids across packs throw. checkOverrides can disable a
    check or reweight its points; extraDimensions adds dimensions beyond the
    6 core ones and whatever the packs themselves declare.
  │
  ▼
buildReportFromContext(ctx, ctx, config, ..., registry, requirements)  src/score.ts
  → runs every Check.run(ctx) in the registry, aggregates each dimension's
    earned/max points into a DimensionScore, and produces per-check
    CheckResults (pass/fail + evidence + remediation + docsUrl).
  │
  ▼
computeLevel(dimensions, totalPercent, requirements)   src/level-requirements.ts
  → walks the L1-L4 ladder (an array of AND-combined LevelRequirementSpecs),
    stopping at the first unmet level and recording its unmet specs as
    nextLevelGaps.
  │
  ▼
renderTerminal / renderMarkdown / renderBadge (report)   src/report/*.ts
  → format the same Report object for a terminal, a Markdown doc (e.g. a PR
    comment), or an SVG badge.
```

`runAudit({ root, config })` (`src/api.ts`) is the single async entry point that wires this
whole pipeline together: it resolves config (explicit `config` param, else
`.harnesslens.json` in `root`, else defaults), resolves and composes packs, builds the
`ScanContext`(s), and calls `buildReportFromContext`. The CLI (`src/cli.ts`) is a thin wrapper
around `runAudit` plus the three renderers — no scoring logic lives in the CLI itself.

**Positioning:** this is a repo-harness maturity scorer, not a certification — every dimension
is additionally mapped to NIST AI RMF / OWASP Agentic AI Top 10 ("maps to"/"aligned to"
language only, see `src/framework-mappings.ts`) and surfaced in all three renderers above. See
the README's [Positioning](./README.md#positioning) section for the full framing, including how
this differs from Factory.ai "Agent Readiness" and agent-ready.org/Cloudflare's Agent-Ready
Scanner.

## The extension model

A **`Check`** is the atomic unit: `{ id, dimension, title, points, remediation, run(ctx) }`,
where `run` returns `{ passed, evidence }`. A **`CheckPack`** is a named bundle of checks
(`{ id, checks: Check[], dimensions?: DimensionInfo[] }`) that can also declare its own custom
dimensions (e.g. the `ai-craft` pack's `company` dimension). `defineCheck`/`definePack`
(`src/define.ts`) are identity functions — they exist purely to give editors type-safe
autocomplete when authoring a literal, matching the `defineConfig`-style helper convention
used elsewhere.

Config-driven composition (`.harnesslens.json`, validated and resolved in `src/config.ts`)
lets a target repo, without forking this package:

- enable/disable a built-in pack, or point `packs.<id>` at a module path (dynamically
  `import()`ed at audit time — see `resolvePackEntry` in `src/api.ts`) or, for programmatic
  callers, a live `CheckPack` object;
- disable an individual check or reweight its `points` (`checks.<id>.enabled` /
  `checks.<id>.points`);
- add dimensions beyond the base 6 (`dimensions`);
- override the L1-L4 maturity ladder (`levels`);
- widen the scan beyond the repo root (`extraRoots`, `scopes.user`/`scopes.system`) and choose
  which score CI gates on (`gate: "maturity" | "effective"`).

`composeRegistry` (`src/registry.ts`) is where packs, overrides, and extra dimensions all get
flattened into the single `{ checks, dimensions }` list `score.ts` scores against — this is
the seam that makes multi-pack composition possible without any pack knowing about any other.

## Future direction

This package's role today is a check-pack scorer consumed by CI (the GitHub Action) and by
humans (CLI/badge/markdown). A larger idea surfaced during the `exit-gate` check-pack work
(which added `AIC-11..AIC-17`) and, more directly, while deciding **not** to couple craftflow's
own live BUILD path to this package: an earlier plan ("Phase B" — craftflow shelling out to
this CLI at BUILD-verify time) was explicitly rejected, because craftflow is mirrored to a
separate, externally-consumed `craftflow-public` repo and cannot depend on an unpublished,
ai-craft-specific package without breaking for anyone using craftflow outside this monorepo.

Two pieces of what was originally an open-ended "badge / certification system" idea are no
longer speculation — both have shipped as part of this same initiative: a data-driven NIST AI
RMF / OWASP Agentic AI Top 10 crosswalk (`src/framework-mappings.ts`, `Report.frameworkMapping`,
surfaced in all three renderers — see the Positioning note above), and a static, self-reported
leaderboard (`leaderboard/` — see that directory's own README) built
end-to-end: allowlist submission parsing with dedup/staleness aggregation, `.textContent`-only
rendering, a CLI writing `site-data.json`, PR-based submission (never direct-commit), and a
`.github/workflows/rebuild-leaderboard.yml` pipeline that builds and publishes the static site
to GitHub Pages on a schedule, on `submissions/**` changes, and on manual dispatch.

What remains genuinely open (most with no design decisions made yet — see the first item's status
note below for the one exception now under construction):

- **A live hosted backend.** This package's scorer is zero-network, filesystem/build-time-only
  by design (see "Determinism/safety guarantees" above), and the static leaderboard's own
  generator (`leaderboard/`) follows the same rule — publishing is CI-driven
  and PR-gated, never a live write path. A dynamic, queryable service (signed/verifiable
  attestations, a live submission API, tiered public/private scoring) would be a new surface,
  not an extension of the existing scorer or the static leaderboard.
  **Status (2026-08-13): under active construction**, no longer just an open idea — an RFC
  (`docs/plans/2026-08-13-live-hosted-backend-plan.md`) and execution plan
  (`docs/plans/2026-08-13-live-hosted-backend-execution-plan.md`) were approved, recommending a
  standalone NestJS + PostgreSQL/TypeORM service packaged via Docker, and Phase 0 (package
  scaffold, entities/migration, docker-compose dev environment), Phase 1 (`POST /submissions`
  — a basic/unsigned-tier live write path with allowlist DTO validation, account/repo
  auto-provisioning, a `rejected_submissions` audit trail, and rate limiting), and Phase 2
  (`GET /repos`, `GET /repos/:org/:repo`, and `GET /repos/:org/:repo/history` — the first live
  read path, public-tier only: latest-per-repo listing and per-repo detail/history, with
  private and never-existed repos returning an identical 404 so existence can't be inferred),
  and Phase 3 (account registration with hashed API-key issuance, an `ApiKeyGuard` for
  account-scoped writes, signing-key registration/revocation, and Ed25519 signature verification
  — always against a server-reconstructed canonical payload, never a client-supplied one — wired
  into `POST /submissions`) have landed under `backend/` — the "verified" trust tier is now a
  real, load-bearing capability, not scaffolding. Phase 3 was a HITL checkpoint: 2 remediation
  cycles closed 2 real CRITICAL findings (cross-account signing-key forgery; a follow-up
  org-account-squatting bug introduced by that fix's own account-resolution write) — see
  `docs/decisions/2026-08-14-verified-tier-signing-key-trust-boundary-decision.md` for the
  decision record. Phase 4 (repo visibility toggle scoped to the owning account; a second
  tenant-isolation layer for private-repo history queries — `QueryService.getPrivateHistory`
  always joins through and filters by the owning `repo.accountId`, with no code path that omits
  it; and wiring the private tier into `GET /repos/:org/:repo` and `.../history` via an
  `OptionalApiKeyGuard` that resolves the caller's account without ever blocking public reads)
  completes the trust-tier model the RFC set out: basic/public (Phases 1-2), verified (Phase 3),
  and now private (Phase 4). This was the plan's second and final HITL checkpoint — its own
  highest-scored risk (multi-tenant data leak) — and the live adversarial re-hunt found zero
  tenant-isolation breaches; the checkpoint's 3 fixed findings (2 HIGH, 1 MEDIUM) were all
  robustness/availability bugs (a guard that violated its own "never throws" contract on
  malformed auth headers, incorrectly blocking public reads; a missing UUID-format check on the
  visibility endpoint causing an uncaught 500; a visibility update scoped by id alone instead of
  the id+accountId-scoped pattern `SigningKeysService.revoke()` already established), not new
  confidentiality gaps — so this phase did not warrant its own decision record; the Phase 3 doc
  above already covers the tenant-isolation precedent these fixes converged on. This new service
  does not modify the existing scorer or static leaderboard.
  See `backend/README.md` (added once the build reaches Phase 5) for local dev instructions.
  Separately, `docs/plans/2026-08-19-evidence-package-plan.md` shipped the CLI's first-ever
  key-management and network capability end to end (Phases 4-6): `harnesslens keygen [--force]`
  (`src/keys.ts`) — see `docs/decisions/2026-08-19-cli-keygen-key-management-decision.md` for the
  decision record — `harnesslens submit <path> --sign ...` (builds and signs a per-check evidence
  package client-side and POSTs it to `POST /submissions`), and `harnesslens verify-package
  <submission-id> --api-url <url>` (fetches `GET /submissions/:id/evidence`, rebuilds the
  canonical payload locally, and independently checks the Ed25519 signature against the returned
  public key — never trusting the backend's own claim about it; see
  `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md` for the
  decision record, including the five remediation cycles that hardened it against malformed/
  adversarial server responses). This closes the roadmap item's
  original framing end to end: a repo owner can generate a key, produce a signed, per-check
  evidence package, submit it, and anyone can independently confirm the signature holds — while
  harnesslens itself still computes no pass/fail accreditation verdict of its own; it only
  produces evidence that a third party can check.
- **Formal ISO/accreditation-style certification.** Previously scoped as a distinct, unscoped
  decision — no longer just an open idea. A design
  (`docs/plans/2026-08-21-formal-certification-design.md`) and execution plan
  (`docs/plans/2026-08-21-formal-certification-plan.md`) were approved for a genuine,
  machine-checkable, independently-signed pass/fail accreditation mechanism, scored against a
  versioned NIST AI RMF / OWASP Agentic AI Top 10 coverage profile (`nist-owasp-baseline-v1`).
  **Status (2026-08-21): Phases 0-5 built and verified** (Phase 6's docs updates are this note;
  Task 6.3's live cross-package round trip is run separately). What shipped is two new,
  structurally separate surfaces, neither of which is this package itself: a
  `backend/src/accreditation/` module (accreditor identity via new `accreditors` +
  `accreditor_signing_keys` tables, an unauthenticated `POST /accreditors` mirroring
  `POST /accounts`, an `AccreditorApiKeyGuard`-guarded + tenant-isolation-checked signing-key
  registration/revocation, and a throttled `POST /submissions/:id/accreditations` that
  server-reconstructs the canonical accreditation payload and rejects any signature not bound to
  the claimed `accreditorId` — the same key-to-identity binding discipline the 2026-08-14
  CRITICAL trust-tier bug established as non-negotiable for this codebase), and a brand-new
  top-level `accreditor/` reference-implementation package (its own `package.json`, no
  dependency on this package's) that owns every piece of pass/fail evaluation logic
  (`evaluateProfile`, the `nist-owasp-baseline-v1` profile data) and ships a
  `keygen`/`evaluate [--submit]`/`verify-accreditation` CLI mirroring the root CLI's own
  key-management and independent-verification pattern. The boundary this item exists to protect
  was never crossed: this package itself still computes no pass/fail verdict of its own — all
  evaluation happens inside the separate `accreditor/` package, and the backend only stores and
  serves a signed opinion from it; `no-certification-claims.spec.ts` (root) was not modified, and
  the same guardrail now has parity coverage on both new surfaces
  (`backend/src/no-certification-claims.spec.ts`,
  `accreditor/src/no-leaked-certification-claims.spec.ts`). Phase 2 (the account-bound signature
  verification path) took 3 remediation cycles to harden a schema-agnostic canonical-payload
  serializer against three real signature-collision bugs (Postgres jsonb key reordering, a
  `__proto__`/integer-key V8 enumeration collision, and an `undefined`/`null` collision) — see
  `docs/decisions/2026-08-21-accreditation-canonical-payload-serialization-decision.md` for the
  decision record.
- How this relates to the existing `runMultiRepoAudit` rollup, which already aggregates
  fleet-wide scores but has no public/external-facing surface today.
  **Status (2026-08-22): built.** A design
  (`docs/plans/2026-08-21-multi-repo-public-surface-design.md`) and execution plan
  (`docs/plans/2026-08-21-multi-repo-public-surface-plan.md`) were approved and built: a new
  `GET /orgs/:org/rollup` read endpoint, backed by a structurally separate `backend/src/orgs/`
  module (`OrgRollupService`, `OrgsController`, `OrgsModule`) that reuses the existing
  `Account`/`Repo`/`Submission` entities (no migration) and the existing `OptionalApiKeyGuard` +
  indistinguishable-404 visibility pattern. `src/multi-repo.ts` and `runMultiRepoAudit` have zero
  functional changes — the relationship stays conceptual parity (same
  `repoCount`/`averageScorePercent`/`averageLevelIndex`/`levelCounts` field names, proven
  byte-identical for those four fields by a golden-file parity test against
  `src/multi-repo.spec.ts`'s own golden test), never code sharing or a runtime dependency; the two
  features intentionally keep running on different, separately-owned data sources (local
  filesystem scan vs. durable backend submissions). The one non-obvious decision worth surfacing
  here: the endpoint returns an argument-less 404, identical in shape, for three distinct
  cases — an org never seen, an org with zero visible repos, and an org whose only repos are
  private and unowned by the caller — generalizing the existing per-repo indistinguishable-404
  rule to the org level rather than inventing a new empty-state convention. See
  `backend/README.md`'s "Org rollup endpoint" section for the full request/response contract.
- **A real detection gap found while prototyping a self-audit badge for craftflow itself**:
  running this package's own CLI against `tools/craftflow-plugin` (a Claude Code plugin bundle
  — `plugins/<name>/skills/`, `plugins/<name>/agents/`, etc.) scored `L0 Unharnessed, 15%`, even
  though craftflow demonstrably has 11 agents, 24 skills, and 24 hooks. The core/ai-craft checks
  assume repo-root conventions (root `AGENTS.md`, root `.claude/skills/`, root `.github/
  workflows/`) that a nested plugin bundle intentionally doesn't follow at its own top level.
  Before a plugin-shaped repo like this one could accurately appear on a badge or the
  leaderboard, it needs either a "plugin-shaped repo" detection mode or a configurable
  path-root remap — submitting one as-is would actively mislead (a low score sitting next to
  prose describing a mature toolset).
  **Status (2026-08-21): shipped.** A design
  (`docs/plans/2026-08-21-plugin-shaped-repo-detection-design.md`) and execution plan
  (`docs/plans/2026-08-21-plugin-shaped-repo-detection-plan.md`) were approved and built end to
  end: a new, standalone `src/harness/plugin-manifest.ts` module that discovers
  `.claude-plugin/plugin.json` anchors anywhere in the scanned tree (not just this monorepo's own
  `tools/<x>/plugins/<y>/` convention) via plain string prefix/suffix matching — deliberately
  never interpolating a discovered anchor path into a dynamic `RegExp`, since anchor directory
  names are untrusted and may contain regex metacharacters. Its `skills`/`subagents`/`hooks`
  artifacts are merged, additively and deduped, into `collectSkills`/`collectSubagents`/
  `collectHookConfigs`/`detectHarnesses` (`src/harness/collectors.ts`), and
  `readNormalizedHooks` (`src/harness/hooks.ts`) was taught to normalize the new
  `claude-code-plugin` `toolId` via the existing `normalizeClaude` parser, tagged under a new
  `claude-code-plugin` `ToolId`. `AIC-01..03` (`src/packs/ai-craft/plugin-detection.ts`) were
  deliberately left unmodified — they remain the correct, separate signal for this monorepo's own
  narrower `tools/<x>/plugins/<y>/` convention, in a different dimension (`company`), and
  regression-proof (`src/parity.spec.ts`, `src/packs/ai-craft/plugin-detection.spec.ts`) confirms
  neither their assertions nor the 5 existing fixture levels moved.
  Live-captured evidence (`node dist/cli.js --root <path> --json`, 2026-08-21):
  scanning `tools/craftflow-plugin` directly as `--root` went from `SKL-01`/`AGT-01`/`HKS-01`
  all FAIL at `L1 Documented, 45/158 (28%)` to all three PASS at `L1 Documented, 69/158 (44%)`
  (`skills` dimension 17/17, 100%; `hooks` dimension 10/17, 59%) — `SKL-01` now finds 90 skills,
  `AGT-01` 27 subagents, and `HKS-01` a valid anchored hooks config, all tagged
  `claude-code-plugin`. Scanning the containing `ai-craft` monorepo as `--root` — where
  `SKL-01`/`AGT-01`/`HKS-01` already passed before this change, for reasons unrelated to the
  plugin bundle — went from `L4 Self-correcting, 138/158 (87%)` to `L4 Self-correcting, 136/158
  (86%)`: the three booleans stayed PASS and `skills` stayed saturated at 17/17 (100%) as
  expected, but `hooks` moved from 15/17 (88%) to 13/17 (76%), a real, non-trivial 2-point
  regression at that scan scope, not the near-zero delta originally expected. Root cause:
  `readNormalizedHooks`'s pre-existing "most declared events wins" tie-break, when handed a
  larger candidate pool that now also includes other nested plugins' anchored hook configs
  discovered by the same anchor scan (e.g. a sibling `cc10x` plugin's `hooks/hooks.json`, which
  declares more event names than whichever config previously won), can pick a worse-fitting
  winner — one that fails `HKS-02` (non-standard event-name schema) and `HKS-05` (anchor-relative
  script-path resolution) where the prior winner apparently passed both. This is a genuine,
  honestly-reported side effect of widening the hook-config candidate pool, not a defect in the
  `SKL-01`/`AGT-01`/`HKS-01` gates this plan targeted (all three remain PASS as designed); it is
  a candidate follow-up if a repo's `hooks` dimension score at monorepo scan scope matters more
  than the boolean gates. The same "most declared events wins" tie-break also affects `HKS-01`'s
  evidence attribution in the flagship `tools/craftflow-plugin`-as-`--root` scan itself: the
  passing `HKS-01` evidence path above is `plugins/cc10x/hooks/hooks.json` (a bundled, vendored
  reference copy of a different plugin), not craftflow's own `plugins/craftflow/hooks.json` — both
  parse successfully so the boolean gate is unaffected, but the check credits the wrong plugin's
  file. The specific score deltas cited above also depend on this developer's local working
  tree — `tools/craftflow-plugin` bundles gitignored, untracked reference copies of other plugins
  under a path this anchor-based collector (unlike `PATH_SPECS`'s dot-prefixed-only matching) is
  the first in this codebase to reach into, and the monorepo scan additionally picks up nested
  `.claude/worktrees/*` checkout copies; a fresh `ai-craft` clone without that local content would
  not reproduce these exact numbers, though the underlying tie-break mechanism generalizes to any
  repo with multiple discoverable `.claude-plugin/plugin.json` anchors.
  Two follow-ups were deliberately deferred rather than fixed here, per
  the plan's explicit scope: `HKS-02..04`'s event-name classification does not yet recognize a
  plugin-anchored config's event schema, and `HKS-05`'s hook-command path resolution stays
  scan-root-relative rather than anchor-relative, so a nested plugin's
  `${CLAUDE_PLUGIN_ROOT}`-relative script references still resolve incorrectly. v1 covers exactly
  three artifact kinds (skills, subagents, hooks) — no `commands`/`mcp` kind was added.

Capturing the still-open ideas here so they aren't lost — not a commitment to build them.

## The built-in packs

- **`core`** (`src/packs/core/`) — the 39 checks in this package's original core check
  catalog, organized one file per dimension-ish grouping (`context.ts`, `skills.ts`, `agents.ts`,
  `hooks.ts`, `sensors.ts`, `ci.ts`, `hygiene.ts`) and assembled into a single `corePack` via
  `definePack`. `ALL_CHECKS` remains exported as a backward-compatible alias for
  `corePack.checks`.
- **`ai-craft`** (`src/packs/ai-craft/`) — company-specific checks this monorepo's own manual
  audit surfaced as gaps in `core`'s repo-root-only detection. The headline motivator is
  **plugin-harness detection** (`plugin-detection.ts`): `core`'s checks only look for
  standard repo-root paths (`.claude/skills/`, `.cursor/rules/`, etc.), so a harness
  *delivered as a plugin* — this monorepo's own
  `tools/<plugin>/plugins/<name>/skills|agents|hooks/...` layout — scored as a false negative
  under `core` alone. Detection is structural (a path-shape regex), not name-coupled to any
  one plugin. The pack also adds NX/changesets release-convention checks
  (`monorepo.ts`), AI-First governance/spec-traceability checks (`governance.ts`), and two
  hygiene template checks (`hygiene.ts`) — all scored under a dedicated `company` dimension.
  A second constituent, `exit-gate.ts`, scores Addy Osmani's 7 agent-output "exit gate" quality
  dimensions (mutation testing, security, accessibility, performance, cost, maintainability,
  comprehensibility) as static CI/config-presence readiness checks (`AIC-11`-`AIC-17`) under
  its own `exit-gate` dimension — see the Decision RFC at
  `docs/plans/2026-08-11-agent-exit-gate-quality-dimensions-rfc.md`. Both `company` and
  `exit-gate` are additive to, never mixed into, `core`'s 6 dimensions.
- **`shield`** (`src/packs/shield/`) — opt-in (`"packs": { "shield": true }`), not in the CLI
  default. Five static checks (`SHD-01`-`SHD-05`) that detect adoption of SHIELD runtime policy
  enforcement: a declared `SHIELD.md`, its compiled `shield.policy.json` in sync with it,
  compilation validated in CI, MCP tool manifests attested, and the hash-chained audit log
  wired in. Scored under its own `runtime-governance` dimension. harnesslens measures whether a
  repo is *set up* for an agent; this pack reports whether the *runtime* layer that constrains
  what the agent may do is in place too. Filesystem-only like every other pack: it never runs
  the SHIELD compiler, so "in sync" means metadata match, not a recompile.

## Determinism/safety guarantees

This is a core design tenet, not an implementation detail: **zero network calls, zero LLM
calls, read-only filesystem access.** Every check runs purely against the in-memory
`ScanContext` built once per scan; nothing under `src/` makes an HTTP request, shells out, or
mutates the target repo. This guarantee governs scanning/auditing specifically; two CLI
subcommands are explicit, opt-in exceptions that write outside that path only when invoked: the
`--badge <path>` flag writes an SVG string the caller asked for, and `harnesslens keygen`
(`src/keys.ts`) writes an Ed25519 private key to `~/.harnesslens/signing-key.json` (outside the
target repo, never touched without running that subcommand). The multi-repo runner
(`src/multi-repo.ts`) upholds the same guarantee explicitly as an exit criterion: no `Date.now()`/random ids/unstable key ordering anywhere in
that file, so auditing the same set of repo paths twice produces byte-identical JSON output.

## Why a config-driven registry

A well-scoped, single-purpose CLI tool with a hardcoded check catalog isn't enough here.
Auditing a fleet of company repos needs three things a single-pack, repo-root-only,
hardcoded-catalog design doesn't offer as a library: config-driven pack composition
(enable/disable/reweight checks per repo, add custom dimensions), a place to encode
company-specific conventions (NX/changesets, AI-First governance, and — critically —
non-repo-root plugin-harness detection, which a repo-root-only detection design structurally
cannot see), and a multi-repo rollup for comparing repos fleet-wide. None of these are
reasonably expressible as configuration on top of a single-pack, repo-root-only design;
building the pack/registry extension layer (`registry.ts`, `config.ts`, `define.ts`) was the
smallest change that made this package's own checks (`ai-craft`) and any future company packs
first-class citizens rather than patches carried against someone else's CLI.
