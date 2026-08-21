/**
 * Phase 5, Task 5.1 -- the INVERSE-direction guardrail. `backend/src/no-certification-claims.spec.ts`
 * (Phase 0) walks `backend/src/**` FROM `backend/` to guard that surface. This spec walks
 * `harnesslens`'s OWN guarded surfaces (`src/**`, `backend/src/submissions/**`,
 * `backend/src/query/**`, `README.md`, `ARCHITECTURE.md`) FROM `accreditor/` -- proving that no
 * future change to `accreditor/` (a future doc cross-reference, a copy-pasted snippet, a shared
 * example) can ever leak certification language back into those surfaces. `accreditor/` is a
 * sibling of `src/`/`backend/`, not nested inside either -- paths below resolve up from
 * `accreditor/src/` to the repo root.
 *
 * Also asserts (Durable Decision / Phase 5 exit criteria): every user-facing surface `accreditor/`
 * itself ships (`accreditor/README.md`, the CLI's `--help` output) contains the required
 * non-official-status disclaimer -- a literal string-presence test, not just prose convention.
 */
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { main } from './cli.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
// accreditor/src -> accreditor -> repo root (accreditor/ sits alongside src/ and backend/).
const REPO_ROOT = path.resolve(__dirname, '..', '..');

// Copied verbatim from src/no-certification-claims.spec.ts -- do not redefine a "close enough"
// variant; this spec's whole point is proving the SAME regex never matches these surfaces.
const FORBIDDEN = /\bcertified\b|\biso[- ]?compliant\b|\bverified\s+(harness|repo(?:sitory)?|secure|compliant)\b/i;

function walkTs(dir: string): string[] {
  const out: string[] = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith('.') || entry.name === 'node_modules') continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...walkTs(full));
    else if (entry.name.endsWith('.ts') && !entry.name.endsWith('.spec.ts')) out.push(full);
  }
  return out;
}

describe('no certification-claim language leaks into harnesslens\'s guarded surfaces via accreditor/', () => {
  it('root src/** (walked from accreditor/) is clean', () => {
    const files = walkTs(path.join(REPO_ROOT, 'src'));
    // Guards against a vacuous pass if this directory were ever emptied/renamed out from under
    // this spec -- an empty walk would make every assertion below trivially true.
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      const text = fs.readFileSync(file, 'utf8');
      expect(FORBIDDEN.test(text), `${file} contains forbidden certification language`).toBe(false);
    }
  });

  it('backend/src/submissions/** and backend/src/query/** (walked from accreditor/) are clean', () => {
    for (const sub of ['submissions', 'query']) {
      const dir = path.join(REPO_ROOT, 'backend', 'src', sub);
      const files = walkTs(dir);
      expect(files.length).toBeGreaterThan(0);
      for (const file of files) {
        const text = fs.readFileSync(file, 'utf8');
        expect(FORBIDDEN.test(text), `${file} contains forbidden certification language`).toBe(false);
      }
    }
  });

  it('README.md and ARCHITECTURE.md (walked from accreditor/) are clean', () => {
    for (const name of ['README.md', 'ARCHITECTURE.md']) {
      const text = fs.readFileSync(path.join(REPO_ROOT, name), 'utf8');
      expect(FORBIDDEN.test(text), `${name} contains forbidden certification language`).toBe(false);
    }
  });

  it('flags a constructed "Verified Secure" claim', () => {
    expect(FORBIDDEN.test('This tool is Verified Secure by our team.')).toBe(true);
  });

  it('does not flag existing legitimate uses of "verified"', () => {
    expect(FORBIDDEN.test('has not been independently verified')).toBe(false);
    expect(FORBIDDEN.test('cross-verified against 3 sources')).toBe(false);
  });
});

describe('accreditor/ non-official-status disclaimer (machine-enforced, not just prose)', () => {
  it('accreditor/README.md contains the required disclaimer substrings', () => {
    const readme = fs.readFileSync(path.join(REPO_ROOT, 'accreditor', 'README.md'), 'utf8');
    expect(readme.toLowerCase()).toContain('reference implementation');
    expect(readme.toLowerCase()).toContain('not an official accrediting body');
  });

  it('the CLI\'s --help output contains the required disclaimer substrings', async () => {
    const stdoutLines: string[] = [];
    const io = {
      stdout: (s: string) => {
        stdoutLines.push(s);
        return true;
      },
      stderr: (s: string) => {
        stdoutLines.push(s);
        return true;
      },
    };
    const result = await main(['--help'], io);
    expect(result.exitCode).toBe(0);
    const help = stdoutLines.join('').toLowerCase();
    expect(help).toContain('reference implementation');
    expect(help).toContain('not an official accrediting body');
  });
});
