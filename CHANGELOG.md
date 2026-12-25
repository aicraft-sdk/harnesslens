# Changelog

All notable changes to `@ai-craft/harnesslens`. Versions follow [SemVer](https://semver.org/);
while the major version is 0, minor releases may change scoring or config.

## Unreleased

### Added
- **Instructions are checked for truth, not only for shape.** `CTX-10` fails when `AGENTS.md`,
  `CLAUDE.md`, `GEMINI.md` or a scoped rule names a package script or `make` target that doesn't
  exist; `CTX-11` does the same for paths, relative links and `@imports`. Both name the file and line.

### Changed
- The `context` dimension is worth 5 more points (3 for `CTX-10`, 2 for `CTX-11`), so scores move
  slightly. A repo with stale instructions, or none, scores lower than before.

## 0.1.1

### Fixed
- Reports now show the real package version. The terminal header and `tool.version` in JSON
  reports said `1.3.1`, a number inherited from upstream.
- The CLI no longer crashes with an `EPIPE` stack trace when the reader of its output closes
  early (e.g. `harnesslens . | head`). The exit code still reflects `--min-level`.
- README: the GitHub Action example now points at `aicraft-sdk/harnesslens/action`, where
  `action.yml` lives.

## 0.1.0

First public release.

### Added
- **`shield` pack** (opt-in, `"packs": { "shield": true }`): five static checks (`SHD-01` to
  `SHD-05`) in a new `runtime-governance` dimension that detect SHIELD runtime policy
  enforcement: declared `SHIELD.md`, compiled policy in sync, compiler run in CI, MCP tool
  manifests attested, audit log wired in. Mapped to NIST AI RMF Govern/Manage and OWASP ASI02,
  ASI04, ASI09.
- **Signed, independently verifiable evidence**: `harnesslens keygen`, `harnesslens submit --sign`
  and `harnesslens verify-package` (Ed25519).
- **Claude Code plugin detection**: skills, agents and hooks shipped inside a `plugin.json`
  plugin now count toward `SKL-01`, `AGT-01` and `HKS-01`.
- **Multi-repo audits and rollup**: `harnesslens multi --config <manifest>`.
- **Governance mapping** of every dimension to NIST AI RMF and OWASP Agentic AI Top 10 in JSON
  reports (`frameworkMapping`).
- Config-driven check packs, per-check overrides, custom dimensions and a configurable maturity
  ladder; the `ai-craft` company pack.
- CI on GitHub Actions (Node 22 and 24) for the library and its sibling packages.

### Changed
- The config file is now `.harnesslens.json`. `.harness-audit.json` is still read, with a
  `DeprecationWarning` (`HARNESSLENS_LEGACY_CONFIG`); having both files is an error.
- Published publicly on npm (`publishConfig.access: public`).

### Fixed
- `HYG-09`'s deep-nesting test no longer overflows the stack while building its own fixture.

## 0.0.2 and earlier

Internal, private releases. Do not use `0.0.1`: it silently produces no output.
