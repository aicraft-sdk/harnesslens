/**
 * Regression guard: `harnesslens . | head` used to crash with an unhandled EPIPE. The handler is
 * installed only on the real bin path, so this runs the built CLI (`npm test` builds it first).
 */
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

const CLI_DIST = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../dist/cli.js');

/** Runs the CLI with the read end of its stdout closed before it can write anything. */
function runWithClosedStdout(args: string[]): Promise<{ code: number | null; stderr: string }> {
  return new Promise((resolve, reject) => {
    const child = cp.spawn(process.execPath, [CLI_DIST, ...args], { stdio: ['ignore', 'pipe', 'pipe'] });
    child.stdout.destroy();
    let stderr = '';
    child.stderr.setEncoding('utf8').on('data', (chunk: string) => (stderr += chunk));
    child.on('error', reject);
    child.on('close', (code) => resolve({ code, stderr }));
  });
}

describe.skipIf(!fs.existsSync(CLI_DIST))('cli with a closed stdout pipe', () => {
  let emptyRepo: string;

  beforeAll(() => {
    emptyRepo = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesslens-cli-epipe-'));
  });
  afterAll(() => {
    fs.rmSync(emptyRepo, { recursive: true, force: true });
  });

  it.each([[[]], [['--json']], [['--md']]])('exits 0 without a stack trace (%j)', async (flags) => {
    expect(await runWithClosedStdout([emptyRepo, ...flags])).toEqual({ code: 0, stderr: '' });
  });

  it('still fails the --min-level gate', async () => {
    expect(await runWithClosedStdout([emptyRepo, '--min-level', '4'])).toEqual({ code: 1, stderr: '' });
  });
});
