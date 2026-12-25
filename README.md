# harnesslens

**Is this repo ready for an AI coding agent, and can you prove it?**

harnesslens scans a repository and scores how well it equips an AI coding agent (Claude Code,
Cursor, Codex and others) with context, guardrails and feedback loops. You get a maturity level
from L0 to L4, the exact gaps that block the next level, and a report you can gate CI on.

The scan is deterministic and filesystem-only: no LLM calls, no network, same input, same
score. Only the opt-in `submit` and `verify-package` commands talk to a server.

## What it adds

harnesslens started as a port of [harness-score](https://github.com/paladini/harness-score) by
Fernando Paladini (see [Credits](#credits)). On top of that scorer it adds:

- **Your own rules.** Check packs and a `.harnesslens.json` config let you enable, disable or
  reweight checks, add dimensions, and redefine the maturity ladder. Company conventions become
  code, not a wiki page.
- **Governance mapping.** Every dimension maps to the NIST AI RMF functions and the OWASP Agentic
  AI Top 10, in every JSON report.
- **Verifiable evidence.** `harnesslens submit` signs a scan with Ed25519, and anyone can re-check
  it with `harnesslens verify-package` without trusting the server that stored it.
- **Many repos at once.** `harnesslens multi` audits a fleet from a manifest and rolls the
  results up.
- **A bridge to runtime enforcement.** The opt-in [`shield` pack](#runtime-governance-the-shield-pack)
  reports whether the runtime layer that limits what the agent may *do* is in place, not only
  whether the repo is set up for it.

## Quickstart

```bash
# Audit the current directory
npx @ai-craft/harnesslens

# Audit a specific repo
npx @ai-craft/harnesslens /path/to/repo

# Gate CI on at least L2 (Guided)
npx @ai-craft/harnesslens --min-level 2

# Or install it as a devDependency
npm install -D @ai-craft/harnesslens
```

## Positioning

harnesslens scores how well a **repository** equips an AI coding agent. It is not a
certification and does not assert compliance with any standard: the NIST AI RMF and OWASP
mappings use "maps to" language only, and no accredited pass/fail mechanism exists against
either framework today.

Adjacent tools answer different questions:
- **harness-score**, the upstream project, scores the same axis for a single repo with a fixed
  check catalog. harnesslens keeps its checks and adds the extension, governance and evidence
  layers above.
- **Factory.ai "Agent Readiness"** scores an org's *agent autonomy readiness*: how much you can
  trust an agent to act, not how well a specific repo is harnessed for one.
- **agent-ready.org / Cloudflare's Agent-Ready Scanner** score a **website's** AI-discoverability
  (llms.txt, schema.org, MCP server cards), not a repo.
- **Runtime policy tools such as SHIELD** decide what an agent may do at the moment it calls a
  tool. harnesslens is static and design-time; the `shield` pack is where the two meet.

## Leaderboard (experimental)

An experimental, self-reported leaderboard aggregates `harnesslens --json` scores across
participating repos into a static site. Every entry is self-reported by the scanned repo's
own maintainers and has not been independently verified — treat it as a directional signal,
not an authoritative ranking. See
[`leaderboard/README.md`](./leaderboard/README.md)
for the submission schema and how to submit your repo's score.

## CLI usage

```
harnesslens [path] [options]
harnesslens multi --config <manifest.json> [options]
harnesslens keygen [--force]
harnesslens submit <path> --sign --repo-id <org/repo> --commit-sha <sha> --key-id <uuid> --api-url <url>
harnesslens verify-package <submission-id> --api-url <url>

Options:
  --root <path>         Repo root to audit (default: positional arg, else cwd)
  --json                 Print the full Report as JSON
  --md                   Print the report as Markdown
  --badge <path>         Write an SVG maturity badge to <path>
  --min-level <N>        Exit 1 if the maturity level index is below N
  --config <manifest>    (multi only) JSON manifest of { "repos": [{ "id", "path" }] }
  --force                (keygen only) overwrite an existing signing key
  --sign                 (submit only) required -- sign the submission with the local key
  --repo-id <org/repo>   (submit only) required
  --commit-sha <sha>     (submit only) required
  --key-id <uuid>        (submit only) required -- the keyId returned by signing-key registration
  --api-url <url>        (submit and verify-package only) required -- backend base URL, e.g. https://api.example.com
  --help, -h             Show this help and exit
```

Examples:

```bash
# Terminal report for the current repo
harnesslens

# JSON report, gated on at least L2 (Guided) — useful in CI
harnesslens --root . --json --min-level 2

# Markdown report (e.g. to post as a PR comment)
harnesslens --md > harness-report.md

# Write an SVG maturity badge alongside the terminal report
harnesslens --badge ./badge.svg

# Audit a fleet of repos from a manifest
harnesslens multi --config ./repos.json --json

# Generate a local Ed25519 signing key (for later signed submission flows)
harnesslens keygen

# Scan, sign, and submit an evidence package to a backend instance
harnesslens submit . --sign --repo-id my-org/my-repo --commit-sha $(git rev-parse HEAD) \
  --key-id <uuid-from-registration> --api-url https://api.example.com

# Independently re-check a submitted evidence package's signature
harnesslens verify-package <submission-id> --api-url https://api.example.com
```

`harnesslens keygen` generates an Ed25519 keypair and writes the private key to
`~/.harnesslens/signing-key.json` (mode `0600`, parent directory `0700`), then prints the base64
public key plus a copy-pasteable registration command. It never prints or transmits the private
key, and never overwrites an existing key file unless `--force` is passed.

`harnesslens submit` runs a scan, signs the resulting evidence package with the local key from
`harnesslens keygen`, and POSTs it to `<api-url>/submissions`. `--sign` is always required — this
CLI has no unsigned submission path. `--repo-id` and `--commit-sha` are always explicit flags,
never auto-detected from the local `git` state. On success it prints the submission id and the
backend's own `verified` boolean from the response body; harnesslens itself never computes or
claims a pass/fail verdict.

`harnesslens verify-package <submission-id> --api-url <url>` closes the loop: it fetches the
submission's evidence (`GET /submissions/:id/evidence`), rebuilds the exact same canonical payload
string locally from the returned fields, and independently checks the Ed25519 signature against
the returned public key — without trusting the backend's own claim about it. It prints
`signature VALID` (exit 0) or `signature INVALID -- <reason>` (exit 1); an unsigned submission or
an unknown/malformed submission id also reports a clear, non-throwing `signature INVALID` reason.
This is what makes the evidence package independently checkable by anyone, not just something
harnesslens itself asserts.

When run with no explicit config, the CLI's own default composes the `core` pack (41 checks, 36 of
them ported from upstream) **and** the `ai-craft` company pack. Programmatic callers of `runAudit()`
default to `core` only — see [Programmatic API](#programmatic-api) below. A
`.harnesslens.json` file in the target repo overrides both defaults outright.

### Are the instructions true?

`CTX-10` and `CTX-11` test what your `AGENTS.md`, `CLAUDE.md`, `GEMINI.md` and scoped rules *say*,
not only that they exist. They fail when an instruction names something the repo doesn't have, and
the evidence gives the file and line:

- **`CTX-10`, commands:** package scripts (`npm run x`, `npm test`, `pnpm x:y`, `yarn x:y`...) and
  `make` targets.
- **`CTX-11`, paths:** file and folder paths in backticks, relative links, and `@imports` in
  `CLAUDE.md`.

They only report what files alone can prove. Left out: `pnpm x` or `yarn x` when no script has that
name (it may be a binary), makefiles with `include` or pattern rules, globs, placeholders,
generated or gitignored paths, and lines that say something was removed or is yet to be created.
Wording is matched in English, so a line in another language about a removed file can be a false
alarm. To switch one off: `"checks": { "CTX-11": { "enabled": false } }`.

## Config file

Drop a `.harnesslens.json` in the repo you're auditing to customize which packs/checks run,
add custom dimensions, override the maturity ladder, or widen the scan beyond the repo itself:

```jsonc
{
  // Pack composition: true enables a built-in pack — "core" is the only pack
  // resolvable by `true` (only it is registered as a built-in). Any other
  // pack (including "ai-craft") must be a module path string pointing at a
  // module whose default (or named "pack") export is a CheckPack, or false
  // to disable. Omitting "packs" entirely defaults to `{ core: true }`.
  "packs": {
    "core": true,
    "custom-pack": "./tools/harness-checks/my-pack.js"
  },

  // Per-check overrides, keyed by check id (e.g. "CTX-01", "AIC-01").
  "checks": {
    "CTX-01": { "enabled": false },
    "SKL-02": { "points": 6 }
  },

  // Extra dimensions beyond the 6 core + any pack-declared ones.
  "dimensions": [{ "id": "security", "title": "Security Reviews" }],

  // Maturity-ladder override: exactly 4 entries (L1-L4), each an AND-combined
  // array of requirement specs. Omit to use the default ladder.
  "levels": [
    [{ "dimension": "context", "minPercent": 40 }],
    [
      { "dimension": "context", "minPercent": 60 },
      { "anyOf": [{ "dimension": "skills", "minPercent": 30 }, { "dimension": "hooks", "minPercent": 30 }] },
      { "dimension": "hygiene", "minPercent": 50 }
    ],
    [
      { "dimension": "sensors", "minPercent": 60 },
      { "dimension": "ci", "minPercent": 50 }
    ],
    [
      { "dimension": "hooks", "minPercent": 70 },
      { "totalMinPercent": 80 }
    ]
  ],

  // Extra filesystem roots to scan in addition to the repo itself.
  "extraRoots": [{ "id": "shared-config", "path": "../shared-ai-config" }],
  "scopes": { "user": false, "system": false },

  // Which score --min-level and CI gates use: "maturity" (repo-only, default)
  // or "effective" (repo + configured extra scopes).
  "gate": "maturity"
}
```

The pre-rename name `.harness-audit.json` is still read, with a deprecation warning; having both
files in one repo is an error. Unknown top-level keys and malformed values fail validation with a specific error message
(see `src/config.ts`). To run the `ai-craft` company pack alongside `core`, either omit
`.harnesslens.json` entirely (the CLI's own default enables both) or call `runAudit()`
programmatically and pass the live `aiCraftPack` object in `config.packs` — see
[Programmatic API](#programmatic-api).

## Programmatic API

```ts
import {
  createScanContext,
  buildReportFromScanContext,
  runAudit,
  corePack,
  aiCraftPack,
  renderTerminal,
  renderMarkdown,
  renderBadge,
} from '@ai-craft/harnesslens';

// Lowest-level: build a ScanContext yourself, then score it.
const ctx = createScanContext('/path/to/repo');
const report = buildReportFromScanContext(ctx);
console.log(renderTerminal(report));
console.log(`L${report.level.index} · ${report.level.name} — ${report.score.percent}%`);

// Higher-level: runAudit resolves config (.harnesslens.json or an explicit
// `config`), composes packs, scans, and scores in one call. Defaults to the
// `core` pack only; add `ai-craft` explicitly for company checks.
const auditReport = await runAudit({
  root: '/path/to/repo',
  config: { packs: { core: true, 'ai-craft': aiCraftPack } },
});
console.log(renderMarkdown(auditReport));
console.log(renderBadge(auditReport)); // SVG string
```

Key exports: `createScanContext`, `buildReport` / `buildReportFromContext` /
`buildReportFromScanContext` (the report-building family, from lowest- to highest-level
input), `runAudit` (config-resolving async entry point), `corePack` / `aiCraftPack` (the two
built-in `CheckPack`s), `renderTerminal` / `renderMarkdown` / `renderBadge` (output
renderers), `defineCheck` / `definePack` (typed authoring helpers), `composeRegistry`
(pack → flat check/dimension list), and `runMultiRepoAudit` (see
[Multi-repo usage](#multi-repo-usage)).

## Maturity model

Repos are scored L0-L4 across the 6 core dimensions (plus any pack- or config-declared extra
dimensions, e.g. `ai-craft`'s `company` and `exit-gate` dimensions):

| Dimension | Title |
|---|---|
| `context` | Context & Guides |
| `skills` | Skills & Commands |
| `hooks` | Hooks & Guardrails |
| `sensors` | Sensors & Feedback |
| `ci` | CI Feedback |
| `hygiene` | Hygiene & Safety |

| Level | Name | Requirement (AND-combined) |
|---|---|---|
| L0 | Unharnessed | (default — no requirements met) |
| L1 | Documented | `context` ≥ 40% |
| L2 | Guided | `context` ≥ 60%, (`skills` ≥ 30% OR `hooks` ≥ 30%), `hygiene` ≥ 50% |
| L3 | Sensing | `sensors` ≥ 60%, `ci` ≥ 50% |
| L4 | Self-correcting | `hooks` ≥ 70%, total ≥ 80% |

A level is reached only when **every** requirement in its row is met; the walk stops at the
first unmet level, and `report.level.nextLevelGaps` lists exactly which requirements are
missing. The ladder is fully config-overridable via `.harnesslens.json`'s `levels` key (see
[Config file](#config-file)) — the interpreter lives in `src/level-requirements.ts`.

## Writing a custom check/pack

```ts
import { defineCheck, definePack } from '@ai-craft/harnesslens';

const hasRunbook = defineCheck({
  id: 'CUST-01',
  dimension: 'context',
  title: 'Has an incident runbook',
  points: 2,
  remediation: 'Add a RUNBOOK.md describing on-call steps.',
  run(ctx) {
    return ctx.has('RUNBOOK.md')
      ? { passed: true, evidence: 'RUNBOOK.md found.' }
      : { passed: false, evidence: 'No RUNBOOK.md found.' };
  },
});

export default definePack({ id: 'my-company', checks: [hasRunbook] });
```

Point this pack's module path at `.harnesslens.json`'s `packs["my-company"]` to compose it
in alongside `core`/`ai-craft` (see [Config file](#config-file)).

## Runtime governance: the `shield` pack

harnesslens tells you whether a repo is **set up** for an AI agent. It can't tell you what the
agent is **allowed to do** when it calls a tool; that is the job of a runtime policy layer such
as SHIELD. The opt-in `shield` pack checks whether that layer is in place:

| Check | What it looks for |
|---|---|
| `SHD-01` | A `SHIELD.md` (or `SHIELD.<name>.md`) at the root or in `policies/`, with `name` and `version` frontmatter |
| `SHD-02` | A compiled `shield.policy.json` whose metadata matches the declared policy |
| `SHD-03` | CI runs the SHIELD compiler, so a broken policy fails the build |
| `SHD-04` | Every configured MCP server has an entry in `mcp-tool-attestations.json` |
| `SHD-05` | The tamper-evident audit log is wired in (`@shieldhq/audit-log` or `SHIELD_AUDIT_HMAC_KEY`) |

Enable it in `.harnesslens.json`:

```json
{ "packs": { "core": true, "shield": true } }
```

Results appear in a separate **Runtime Governance (SHIELD)** dimension, so they never change
the 6 core dimension scores.

## GitHub Action usage

```yaml
- uses: actions/checkout@v4
- uses: aicraft-sdk/harnesslens/action@v0.1.1
  with:
    root: '.'
    min-level: '2'
    badge: 'harness-badge.svg'
```

Inputs: `root` (default `.`), `min-level` (fails the step when below this level), `badge`
(path to write an SVG badge), `version` (npm dist-tag/version of `@ai-craft/harnesslens` to
install, default `latest`). Outputs: `level` (resolved maturity level index) and
`score-percent`. See `action/action.yml`.

## Multi-repo usage

```ts
import { runMultiRepoAudit, loadRepoManifest } from '@ai-craft/harnesslens';

const entries = loadRepoManifest('./repos.json'); // { "repos": [{ "id", "path" }] }
const result = await runMultiRepoAudit(entries);
console.log(result.rollup); // { repoCount, averageScorePercent, averageLevelIndex, levelCounts, failedCount }
```

Or via the CLI: `harnesslens multi --config ./repos.json`. Each repo is audited in
parallel and isolated — one bad path or malformed config fails only that entry (see its
`error` field), not the whole run.

## Credits

harnesslens is built on [harness-score](https://github.com/paladini/harness-score) by Fernando
Paladini (MIT). The scanner, scorer, report renderers, harness detection and the 36 original
checks in the `core` pack are ported from it, with their pass/fail semantics unchanged. Thank you, Fernando.
If you only need a single-repo score with the original catalog, use harness-score directly.

See [`NOTICE`](./NOTICE) for exactly what was ported and what differs, and
[`THIRD_PARTY_LICENSES/`](./THIRD_PARTY_LICENSES) for the upstream license text.

## License

MIT. See [`LICENSE`](./LICENSE).

## More

- [`ARCHITECTURE.md`](./ARCHITECTURE.md) — how the scanner, registry, scorer, and renderers
  fit together, and the extension model.
- [`CONTRIBUTING.md`](./CONTRIBUTING.md) — dev setup, commands, and PR expectations.
