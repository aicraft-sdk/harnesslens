/**
 * Subprocess-spawn regression guard for the documented `accreditor/README.md` invocation.
 *
 * All other `cli.spec.ts` tests call `main(argv, io)` directly, which bypasses both Node's real
 * ESM module resolution (`.js`-extension relative imports resolved against on-disk files) and
 * the `isMainModule()` entry-point guard entirely. That is exactly how a broken build/entry-point
 * could ship with a fully green in-process test suite: `node dist/cli.js --help` (the command
 * `accreditor/README.md` documents) previously crashed with `ERR_MODULE_NOT_FOUND` when run
 * directly against `src/cli.ts`, and printed nothing at all even against a built `dist/cli.js`
 * because no `isMainModule()` guard ever called `main()`.
 *
 * This test spawns the actual documented command as a real child process and asserts on real
 * stdout -- the only test in this package that exercises the real `node dist/cli.js` invocation
 * path, mirroring `src/cli-symlink.spec.ts`'s role for the root `harnesslens` CLI.
 */
import * as cp from 'node:child_process';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_DIST = path.resolve(__dirname, '../dist/cli.js');
const distExists = fs.existsSync(CLI_DIST);

if (!distExists) {
  // eslint-disable-next-line no-console
  console.warn(
    `[cli-subprocess.spec.ts] Skipping subprocess regression tests: ${CLI_DIST} does not exist yet. Run \`npm run build\` first.`,
  );
}

describe('accreditor CLI subprocess invocation (regression: entry-point + module resolution)', () => {
  it.skipIf(!distExists)('prints the HELP banner and exits 0 when `node dist/cli.js --help` is run as a real subprocess', () => {
    const result = cp.spawnSync(process.execPath, [CLI_DIST, '--help'], { encoding: 'utf8' });

    expect(result.status).toBe(0);
    expect(result.stdout.length).toBeGreaterThan(0);
    expect(result.stdout).toContain('Usage:');
    expect(result.stdout).toContain('DISCLAIMER');
  });

  describe('keygen', () => {
    let tmpHome: string;
    const originalHome = process.env.HOME;

    beforeEach(() => {
      tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'accreditor-cli-subprocess-keygen-'));
      process.env.HOME = tmpHome;
    });
    afterEach(() => {
      process.env.HOME = originalHome;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    });

    it.skipIf(!distExists)('prints the public key and a registration command, exits 0, as a real subprocess', () => {
      const result = cp.spawnSync(process.execPath, [CLI_DIST, 'keygen'], {
        encoding: 'utf8',
        env: { ...process.env, HOME: tmpHome },
      });

      expect(result.status).toBe(0);
      expect(result.stdout).toContain('Public key (base64):');
      expect(result.stdout).toContain('signing-keys');
      expect(result.stdout).not.toMatch(/private/i);
    });
  });
});
