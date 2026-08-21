#!/usr/bin/env node
/**
 * `accreditor` CLI (Phase 4, Task 4.2) -- `keygen`, `evaluate`, `verify-accreditation`. No
 * commander dependency (mirrors `src/cli.ts`'s manual-argv-parser convention;
 * `agentic-accreditation-reference`'s own `"dependencies": {}` zero-runtime-dependency
 * convention).
 *
 * `evaluate` and `verify-accreditation` both consume untrusted HTTP responses from a `backend/`
 * instance this CLI does not control. Every guard from
 * `docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md`'s checklist
 * is applied from this file's first commit: try/catch around fetch and `res.json()`, a null-body
 * guard, an `Array.isArray()` guard (not just `typeof x === 'object'`, which is also true for
 * arrays), and a malformed-key/malformed-shape guard -- never a crash, never a false success.
 */

import { createPublicKey, sign, verify } from 'node:crypto';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateAndSaveAccreditorKey, loadAccreditorKey } from './keys.js';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from './canonical-accreditation-payload.js';
import { evaluateProfile, type ProfileEvidence } from './evaluate.js';
import { nistOwaspBaselineV1 } from './profiles/nist-owasp-baseline-v1.js';

export interface CliIO {
  stdout: (s: string) => boolean;
  stderr: (s: string) => boolean;
}

export interface CliResult {
  exitCode: number;
}

const defaultIO: CliIO = {
  stdout: (s) => process.stdout.write(s),
  stderr: (s) => process.stderr.write(s),
};

// This is a reference implementation, not an official accrediting body -- machine-enforced by
// accreditor/src/no-leaked-certification-claims.spec.ts (Phase 5), which asserts this exact
// disclaimer text is present in --help output, not just documented in prose.
const HELP = `accreditor -- reference NIST-AI-RMF/OWASP-Agentic-Top-10 profile evaluator for harnesslens evidence packages

DISCLAIMER: This is a reference implementation only. It is not an official accrediting body, and
a PASS/FAIL verdict it produces is not a legal, regulatory, or industry certification of any kind.

Usage:
  accreditor keygen [--force]
  accreditor evaluate <submission-id> --api-url <url> [--submit --accreditor-id <uuid> --accreditor-key-id <uuid>]
  accreditor verify-accreditation <accreditation-id> --api-url <url>

Options:
  --force                    (keygen only) overwrite an existing signing key
  --api-url <url>             required -- backend base URL, e.g. https://api.example.com
  --submit                    (evaluate only) sign the verdict and POST it as an accreditation record
  --accreditor-id <uuid>      (evaluate --submit only) required -- your registered accreditor id
  --accreditor-key-id <uuid>  (evaluate --submit only) required -- the keyId returned by signing-key registration
  --help, -h                 Show this help and exit
`;

type Subcommand = 'keygen' | 'evaluate' | 'verify-accreditation';

interface ParsedArgs {
  subcommand?: Subcommand;
  help: boolean;
  force: boolean;
  apiUrl?: string;
  submit: boolean;
  accreditorId?: string;
  accreditorKeyId?: string;
  submissionId?: string;
  accreditationId?: string;
}

type ParseResult = { args: ParsedArgs } | { error: string };

function parseArgs(argv: string[]): ParseResult {
  const rest = [...argv];
  let subcommand: Subcommand | undefined;
  if (rest[0] === 'keygen' || rest[0] === 'evaluate' || rest[0] === 'verify-accreditation') {
    subcommand = rest[0];
    rest.shift();
  }

  let help = false;
  let force = false;
  let apiUrl: string | undefined;
  let submit = false;
  let accreditorId: string | undefined;
  let accreditorKeyId: string | undefined;
  let positional: string | undefined;

  for (let i = 0; i < rest.length; i += 1) {
    const arg = rest[i];
    switch (arg) {
      case '--help':
      case '-h':
        help = true;
        break;
      case '--force':
        force = true;
        break;
      case '--submit':
        submit = true;
        break;
      case '--api-url': {
        const value = rest[i + 1];
        if (!value) return { error: '--api-url requires an argument' };
        apiUrl = value;
        i += 1;
        break;
      }
      case '--accreditor-id': {
        const value = rest[i + 1];
        if (!value) return { error: '--accreditor-id requires an argument' };
        accreditorId = value;
        i += 1;
        break;
      }
      case '--accreditor-key-id': {
        const value = rest[i + 1];
        if (!value) return { error: '--accreditor-key-id requires an argument' };
        accreditorKeyId = value;
        i += 1;
        break;
      }
      default:
        if (arg === undefined) break;
        if (arg.startsWith('--')) return { error: `unknown flag: ${arg}` };
        if (positional !== undefined) return { error: `unexpected argument: ${arg}` };
        positional = arg;
    }
  }

  return {
    args: {
      subcommand,
      help,
      force,
      apiUrl,
      submit,
      accreditorId,
      accreditorKeyId,
      submissionId: subcommand === 'evaluate' ? positional : undefined,
      accreditationId: subcommand === 'verify-accreditation' ? positional : undefined,
    },
  };
}

/** `accreditor keygen [--force]` -- generates and saves an Ed25519 signing key, then prints the
 * public key plus a copy-pasteable registration command. Never prints the private key. */
async function runKeygenCommand(io: CliIO, force: boolean): Promise<CliResult> {
  try {
    const { publicKeyBase64, keyFilePath } = generateAndSaveAccreditorKey({ force });
    io.stdout(`Ed25519 signing key generated and saved to ${keyFilePath} (permissions 0600).\n`);
    io.stdout(`Public key (base64): ${publicKeyBase64}\n\n`);
    io.stdout('Register it with your accreditor account (replace <accreditorId>, <apiKey> with your own):\n');
    io.stdout(
      `  curl -X POST <api-url>/accreditors/<accreditorId>/signing-keys \\\n` +
        `    -H "Authorization: Bearer <apiKey>" -H "Content-Type: application/json" \\\n` +
        `    -d '{"publicKey":"${publicKeyBase64}"}'\n\n`,
    );
    io.stdout('Save the returned keyId -- pass it to `accreditor evaluate --submit --accreditor-key-id <keyId>`.\n');
    return { exitCode: 0 };
  } catch (error) {
    io.stderr(`accreditor keygen: ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1 };
  }
}

/** Parses a 2xx-or-not fetch Response body defensively -- never lets a malformed/adversarial body
 * crash the caller or silently masquerade as success. Mirrors the exact guard checklist from
 * docs/decisions/2026-08-19-cli-verify-package-independent-verification-decision.md. */
async function readJsonBody(res: Awaited<ReturnType<typeof fetch>>): Promise<{ ok: true; body: unknown } | { ok: false; reason: string }> {
  let body: unknown;
  try {
    body = await res.json();
  } catch (error) {
    return { ok: false, reason: `could not parse response as JSON -- ${error instanceof Error ? error.message : String(error)}` };
  }
  // `typeof x === 'object'` is also true for arrays, so `Array.isArray` must be checked
  // separately -- otherwise a JSON-array body silently bypasses the malformed-response guard.
  if (body === null || typeof body !== 'object' || Array.isArray(body)) {
    return { ok: false, reason: 'malformed response body (not a JSON object)' };
  }
  return { ok: true, body };
}

/** `accreditor evaluate <submission-id> --api-url <url> [--submit --accreditor-id <uuid>
 * --accreditor-key-id <uuid>]` -- fetches `GET /submissions/:id/evidence`, guards the response
 * shape, runs the pure `evaluateProfile`, prints PASS/FAIL + breakdown, and optionally signs +
 * POSTs the verdict as a new accreditation record. */
async function runEvaluateCommand(args: ParsedArgs, io: CliIO, fetchImpl: typeof fetch): Promise<CliResult> {
  if (!args.submissionId) {
    io.stderr('accreditor evaluate: a submission id is required\n');
    return { exitCode: 1 };
  }
  if (!args.apiUrl) {
    io.stderr('accreditor evaluate: --api-url is required\n');
    return { exitCode: 1 };
  }
  if (args.submit) {
    if (!args.accreditorId) {
      io.stderr('accreditor evaluate --submit: --accreditor-id is required\n');
      return { exitCode: 1 };
    }
    if (!args.accreditorKeyId) {
      io.stderr('accreditor evaluate --submit: --accreditor-key-id is required\n');
      return { exitCode: 1 };
    }
  }

  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetchImpl(`${args.apiUrl}/submissions/${args.submissionId}/evidence`);
  } catch (error) {
    io.stderr(`accreditor evaluate: request failed -- ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1 };
  }
  if (!res.ok) {
    io.stderr(
      `accreditor evaluate: ${res.status === 404 ? 'submission not found' : `request failed (${res.status})`}\n`,
    );
    return { exitCode: 1 };
  }

  const parsed = await readJsonBody(res);
  if (!parsed.ok) {
    io.stderr(`accreditor evaluate: malformed evidence response -- ${parsed.reason}\n`);
    return { exitCode: 1 };
  }
  const evidenceBody = parsed.body as { checks?: unknown; frameworkMapping?: unknown };

  // Guard checklist item from the critical prior-phase context: `evaluateProfile` does not itself
  // guard `evidence.checks` being non-array-non-null (only null/undefined). Reject/guard here,
  // before constructing the evidence object handed to `evaluateProfile`.
  if (evidenceBody.checks !== null && evidenceBody.checks !== undefined && !Array.isArray(evidenceBody.checks)) {
    io.stderr('accreditor evaluate: malformed evidence response -- checks is present but not an array\n');
    return { exitCode: 1 };
  }
  const frameworkMapping =
    evidenceBody.frameworkMapping !== null &&
    typeof evidenceBody.frameworkMapping === 'object' &&
    !Array.isArray(evidenceBody.frameworkMapping)
      ? (evidenceBody.frameworkMapping as ProfileEvidence['frameworkMapping'])
      : {};
  const evidence: ProfileEvidence = {
    checks: (evidenceBody.checks ?? null) as ProfileEvidence['checks'],
    frameworkMapping,
  };

  let result: ReturnType<typeof evaluateProfile>;
  try {
    result = evaluateProfile(evidence, nistOwaspBaselineV1);
  } catch (error) {
    io.stderr(`accreditor evaluate: ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1 };
  }

  io.stdout(`Verdict: ${result.verdict === 'pass' ? 'PASS' : 'FAIL'} (profile: ${nistOwaspBaselineV1.id}@${nistOwaspBaselineV1.version})\n`);
  io.stdout(`${JSON.stringify(result.breakdown, null, 2)}\n`);

  if (!args.submit) {
    return { exitCode: 0 };
  }

  let privateKey: ReturnType<typeof loadAccreditorKey>['privateKey'];
  try {
    ({ privateKey } = loadAccreditorKey());
  } catch (error) {
    io.stderr(`accreditor evaluate --submit: ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1 };
  }

  const issuedAt = new Date().toISOString();
  const canonicalFields: CanonicalAccreditationFields = {
    submissionId: args.submissionId,
    profileId: nistOwaspBaselineV1.id,
    profileVersion: nistOwaspBaselineV1.version,
    verdict: result.verdict,
    breakdown: result.breakdown,
    issuedAt,
  };
  const canonicalPayload = buildAccreditationCanonicalPayload(canonicalFields);
  const signature = sign(null, Buffer.from(canonicalPayload, 'utf8'), privateKey).toString('base64');

  let submitRes: Awaited<ReturnType<typeof fetch>>;
  try {
    submitRes = await fetchImpl(`${args.apiUrl}/submissions/${args.submissionId}/accreditations`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        accreditorId: args.accreditorId,
        keyId: args.accreditorKeyId,
        profileId: nistOwaspBaselineV1.id,
        profileVersion: nistOwaspBaselineV1.version,
        verdict: result.verdict,
        breakdown: result.breakdown,
        issuedAt,
        signature,
      }),
    });
  } catch (error) {
    io.stderr(`accreditor evaluate --submit: request failed -- ${error instanceof Error ? error.message : String(error)}\n`);
    return { exitCode: 1 };
  }

  const submitParsed = await readJsonBody(submitRes);
  if (!submitParsed.ok) {
    if (submitRes.ok) {
      // The server claimed success (2xx) but returned a body we cannot trust -- treat as a hard
      // error rather than silently reporting a fake success (mirrors runSubmitCommand's discipline).
      io.stderr(`accreditor evaluate --submit: server returned ${submitRes.status} with an unexpected response body -- ${submitParsed.reason}\n`);
      return { exitCode: 1 };
    }
    // On a rejection path, a non-JSON/malformed body is tolerated -- the status text alone still
    // gets surfaced below.
  }
  const submitBody = submitParsed.ok ? (submitParsed.body as { id?: string; verdict?: string; message?: string }) : {};

  if (!submitRes.ok) {
    io.stderr(
      `accreditor evaluate --submit: server rejected the accreditation (${submitRes.status}) -- ${submitBody.message ?? submitRes.statusText ?? 'unknown error'}\n`,
    );
    return { exitCode: 1 };
  }

  io.stdout(`Accreditation submitted: id=${submitBody.id} verdict=${submitBody.verdict}\n`);
  return { exitCode: 0 };
}

// CLI-local Ed25519 verification -- deliberately not imported from anywhere else in this package
// (Purity boundary map, plan doc: this command is thin orchestration only). Ed25519 keys are
// exchanged as base64-encoded raw 32-byte public keys and base64-encoded raw 64-byte signatures.
function verifyEd25519Raw(publicKeyBase64: string, payload: string, signatureBase64: string): boolean {
  const x = Buffer.from(publicKeyBase64, 'base64').toString('base64url');
  const keyObject = createPublicKey({ key: { kty: 'OKP', crv: 'Ed25519', x }, format: 'jwk' });
  return verify(null, Buffer.from(payload, 'utf8'), keyObject, Buffer.from(signatureBase64, 'base64'));
}

/** `accreditor verify-accreditation <accreditation-id> --api-url <url>` -- fetches
 * `GET /accreditations/:id`, rebuilds the canonical payload locally with this package's own
 * mirror, and verifies the Ed25519 signature independently of the backend's own claim. Never
 * throws for a 404, an unsigned record, or a malformed/adversarial response body -- always prints
 * a structured `signature VALID`/`INVALID -- <reason>` and exits 0/1. */
async function runVerifyAccreditationCommand(args: ParsedArgs, io: CliIO, fetchImpl: typeof fetch): Promise<CliResult> {
  if (!args.accreditationId) {
    io.stderr('accreditor verify-accreditation: an accreditation id is required\n');
    return { exitCode: 1 };
  }
  if (!args.apiUrl) {
    io.stderr('accreditor verify-accreditation: --api-url is required\n');
    return { exitCode: 1 };
  }

  const fail = (reason: string): CliResult => {
    io.stdout(`accreditor verify-accreditation: signature INVALID -- ${reason}\n`);
    return { exitCode: 1 };
  };

  let res: Awaited<ReturnType<typeof fetch>>;
  try {
    res = await fetchImpl(`${args.apiUrl}/accreditations/${args.accreditationId}`);
  } catch (error) {
    return fail(`request failed -- ${error instanceof Error ? error.message : String(error)}`);
  }
  if (!res.ok) {
    return fail(res.status === 404 ? 'accreditation not found' : `request failed (${res.status})`);
  }

  const parsed = await readJsonBody(res);
  if (!parsed.ok) {
    return fail(parsed.reason);
  }
  const body = parsed.body as CanonicalAccreditationFields & { signature: string | null; publicKey: string | null };

  if (!body.signature || !body.publicKey) {
    return fail('accreditation is unsigned -- nothing to cryptographically verify');
  }

  let valid: boolean;
  try {
    const canonical = buildAccreditationCanonicalPayload({
      submissionId: body.submissionId,
      profileId: body.profileId,
      profileVersion: body.profileVersion,
      verdict: body.verdict,
      breakdown: body.breakdown,
      issuedAt: body.issuedAt,
    });
    valid = verifyEd25519Raw(body.publicKey, canonical, body.signature);
  } catch {
    return fail('malformed accreditation response');
  }

  if (!valid) {
    return fail('signature does not match the accreditation payload (tampered, wrong key, or corrupted)');
  }
  io.stdout('accreditor verify-accreditation: signature VALID -- the accreditation record matches what was signed.\n');
  return { exitCode: 0 };
}

export interface CliDeps {
  fetchImpl?: typeof fetch;
}

/** CLI entry point. Tests call this directly with a fake `io`; the real bin (`isMainModule` guard
 * below) uses `defaultIO`. */
export async function main(argv: string[], io: CliIO = defaultIO, deps: CliDeps = {}): Promise<CliResult> {
  const parsed = parseArgs(argv);
  if ('error' in parsed) {
    io.stderr(`accreditor: ${parsed.error}\n\n${HELP}`);
    return { exitCode: 1 };
  }

  const { args } = parsed;
  if (args.help) {
    io.stdout(HELP);
    return { exitCode: 0 };
  }
  if (!args.subcommand) {
    io.stderr(`accreditor: a subcommand is required (keygen, evaluate, verify-accreditation)\n\n${HELP}`);
    return { exitCode: 1 };
  }

  if (args.subcommand === 'keygen') {
    return runKeygenCommand(io, args.force);
  }
  if (args.subcommand === 'evaluate') {
    return runEvaluateCommand(args, io, deps.fetchImpl ?? fetch);
  }
  return runVerifyAccreditationCommand(args, io, deps.fetchImpl ?? fetch);
}

function isMainModule(): boolean {
  try {
    if (typeof process.argv[1] !== 'string') return false;
    const here = fileURLToPath(import.meta.url);
    // process.argv[1] may be a symlink (e.g. a global/local npm bin install) -- path.resolve()
    // does not dereference symlinks, so it must be realpath'd before comparing against the
    // ESM-resolved (already-real) `here` path. Mirrors the root `src/cli.ts`'s guard exactly.
    return fs.realpathSync(process.argv[1]) === here;
  } catch {
    return false;
  }
}

if (isMainModule()) {
  void (async (): Promise<void> => {
    const result = await main(process.argv.slice(2));
    // Set process.exitCode instead of calling process.exit() directly: process.exit() can
    // truncate pending async stdout writes (defaultIO.stdout uses process.stdout.write, which is
    // asynchronous when stdout is a pipe -- e.g. child_process.spawnSync, CI log capture, `| tee`).
    // Setting exitCode and letting Node exit naturally once the event loop drains guarantees
    // buffered stdio flushes first. See: https://nodejs.org/api/process.html#process_process_exit_code
    process.exitCode = result.exitCode;
  })();
}
