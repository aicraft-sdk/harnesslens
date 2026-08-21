# accreditor

`accreditor` is a **reference implementation** of a pure NIST-AI-RMF / OWASP-Agentic-Top-10
profile evaluator for `harnesslens` signed evidence packages.

> **DISCLAIMER: This is a reference implementation only.** `accreditor` is not an official accrediting body, and a PASS/FAIL verdict it produces is not a legal, regulatory, or industry
> certification of any kind. It exists to demonstrate what a genuine, machine-checkable,
> independently-signed pass/fail decision *could* look like on top of `harnesslens`'s already-shipped
> signed evidence packages — nothing more.

See `docs/plans/2026-08-21-formal-certification-design.md` and
`docs/plans/2026-08-21-formal-certification-plan.md` for the full design rationale, including why
this lives as a standalone, structurally separate package rather than as part of `harnesslens`
itself, and why `harnesslens` never computes, stores, or claims a certification verdict of its own.

## What this is

- A **standalone, structurally separate** top-level package in this monorepo — no workspace link,
  no shared import with `harnesslens`'s own `src/**` CLI or `backend/`. It only talks to a running
  `backend/` instance over its public HTTP API, the same way any third party could.
- A **pure evaluator** (`evaluateProfile`) that reads a submission's already-signed evidence
  (`GET /submissions/:id/evidence`) and checks it against a versioned coverage profile
  (`nist-owasp-baseline-v1` in this release) — deterministic, offline, no side effects.
- A **small CLI** (`keygen`, `evaluate`, `verify-accreditation`) that wraps the evaluator with
  Ed25519 signing/verification, so an accreditation record is independently checkable by anyone,
  not just trusted because this tool printed it.
- Explicitly **not** a certification authority, standards body, or legal attestation service. See
  the disclaimer above and in every `--help` output.

## How to use it

### 1. Register an accreditor account and signing key

```bash
curl -X POST <api-url>/accreditors -H "Content-Type: application/json" -d '{"name":"my-accreditor-org"}'
# -> { "id": "<accreditorId>", "apiKey": "<raw key, shown once>" }
```

```bash
cd accreditor && npm install && npm run build
node dist/cli.js keygen
# -> prints a public key and a ready-to-run curl command to register it:
curl -X POST <api-url>/accreditors/<accreditorId>/signing-keys \
  -H "Authorization: Bearer <apiKey>" -H "Content-Type: application/json" \
  -d '{"publicKey":"<publicKeyBase64>"}'
# -> { "keyId": "<uuid>", ... }
```

The signing key is generated with `node:crypto` (Ed25519) and saved locally to
`~/.harnesslens-accreditor/signing-key.json` with `0600` file / `0700` directory permissions. The
private key is never printed and never leaves your machine.

### 2. Evaluate a submission

```bash
node dist/cli.js evaluate <submission-id> --api-url <api-url>
```

Fetches the submission's signed evidence, runs the pure `evaluateProfile` against
`nist-owasp-baseline-v1`, and prints a PASS/FAIL verdict with a per-requirement breakdown. Nothing
is written anywhere yet.

### 3. Sign and submit an accreditation record

```bash
node dist/cli.js evaluate <submission-id> --api-url <api-url> \
  --submit --accreditor-id <accreditorId> --accreditor-key-id <keyId>
```

Signs the verdict with your local Ed25519 key and `POST`s it to
`/submissions/:id/accreditations`. The backend independently re-verifies the signature and that it
is bound to the claimed `accreditorId` before persisting anything — this tool's own signature is
never trusted on its word alone.

### 4. Independently verify an accreditation record

```bash
node dist/cli.js verify-accreditation <accreditation-id> --api-url <api-url>
```

Fetches the record, rebuilds the canonical payload with this package's own independently
maintained implementation, and verifies the Ed25519 signature locally — proving the record was not
tampered with after issuance, without trusting the backend's own claim that it is valid.

## Guardrails

- `src/no-leaked-certification-claims.spec.ts` proves this package can never leak forbidden
  certification-claim language (`certified`, `ISO-compliant`, `verified harness/repo/secure/
  compliant`) back into `harnesslens`'s own guarded surfaces (`src/**`, `backend/src/submissions/**`,
  `backend/src/query/**`, `README.md`, `ARCHITECTURE.md`), and that this README and the CLI's
  `--help` output always carry the disclaimer above.
- `src/evaluate.spec.ts` proves the evaluator is pure and deterministic, and that flipping a single
  check's `passed` flag can flip the aggregate verdict (sensitivity property).
- Every network response this CLI reads from a `backend/` instance is treated as untrusted and
  defensively parsed (malformed body, JSON-array body, missing fields) — see
  `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md` for the full
  checklist this package's `cli.ts` applies from its first commit.

## Development

```bash
cd accreditor
npm install
npm run build      # tsc -p tsconfig.json -> dist/cli.js (real Node module resolution, no --experimental-strip-types)
npm test           # vitest run (builds dist/ first via "pretest")
npm run typecheck  # tsc --noEmit
```

The CLI is always run as compiled JavaScript (`node dist/cli.js ...`), never `.ts` directly --
Node's `--experimental-strip-types` does not remap this package's `.js`-extension relative imports
to the sibling `.ts` source files on disk, so running `src/cli.ts` directly fails with
`ERR_MODULE_NOT_FOUND`. This mirrors `harnesslens`'s own root CLI, which is likewise only ever
shipped/run as compiled `dist/cli.js`, never raw `src/cli.ts`.
