import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { generateKeyPairSync, sign } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { main } from './cli.js';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from './canonical-accreditation-payload.js';

function makeIO() {
  const stdoutLines: string[] = [];
  const stderrLines: string[] = [];
  return {
    stdoutLines,
    stderrLines,
    io: {
      stdout: (s: string) => {
        stdoutLines.push(s);
        return true;
      },
      stderr: (s: string) => {
        stderrLines.push(s);
        return true;
      },
    },
  };
}

const PASSING_EVIDENCE = {
  checks: [
    { id: 'c1', dimension: 'dim-a', passed: true },
    { id: 'c2', dimension: 'dim-b', passed: true },
    { id: 'c3', dimension: 'dim-c', passed: true },
    { id: 'c4', dimension: 'dim-d', passed: true },
  ],
  frameworkMapping: {
    'dim-a': { nistFunctions: ['Govern'], owaspIds: [] },
    'dim-b': { nistFunctions: ['Map'], owaspIds: [] },
    'dim-c': { nistFunctions: ['Measure'], owaspIds: [] },
    'dim-d': { nistFunctions: ['Manage'], owaspIds: [] },
  },
};

const FAILING_EVIDENCE = {
  checks: [
    { id: 'c1', dimension: 'dim-a', passed: false },
    { id: 'c2', dimension: 'dim-b', passed: true },
    { id: 'c3', dimension: 'dim-c', passed: true },
    { id: 'c4', dimension: 'dim-d', passed: true },
  ],
  frameworkMapping: PASSING_EVIDENCE.frameworkMapping,
};

describe('accreditor CLI — --help', () => {
  it('prints usage and exits 0', async () => {
    const { io, stdoutLines } = makeIO();
    const result = await main(['--help'], io);
    expect(result.exitCode).toBe(0);
    expect(stdoutLines.join('')).toContain('Usage:');
  });
});

describe('accreditor CLI — no/unknown subcommand', () => {
  it('exits 1 with an actionable message when no subcommand is given', async () => {
    const { io, stderrLines } = makeIO();
    const result = await main([], io);
    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/subcommand/i);
  });
});

describe('accreditor keygen', () => {
  let tmpHome: string;
  const originalHome = process.env.HOME;

  beforeEach(() => {
    tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'accreditor-cli-keygen-test-'));
    process.env.HOME = tmpHome;
  });
  afterEach(() => {
    process.env.HOME = originalHome;
    fs.rmSync(tmpHome, { recursive: true, force: true });
  });

  it('prints the public key and a registration command, exits 0', async () => {
    const { io, stdoutLines } = makeIO();
    const result = await main(['keygen'], io);
    expect(result.exitCode).toBe(0);
    const out = stdoutLines.join('');
    expect(out).toContain('Public key (base64):');
    expect(out).toContain('signing-keys');
    expect(out).not.toMatch(/private/i);
  });

  it('exits 1 with an actionable message when a key already exists and --force is not passed', async () => {
    const { io: io1 } = makeIO();
    await main(['keygen'], io1);
    const { io: io2, stderrLines } = makeIO();
    const result = await main(['keygen'], io2);
    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/already exists/i);
  });
});

describe('accreditor evaluate', () => {
  it('exits 1 when the submission id is missing', async () => {
    const { io, stderrLines } = makeIO();
    const result = await main(['evaluate'], io);
    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/submission id/i);
  });

  it('exits 1 when --api-url is omitted', async () => {
    const { io, stderrLines } = makeIO();
    const result = await main(['evaluate', 'sub-1'], io);
    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/--api-url/);
  });

  it('golden path: prints PASS and the breakdown, exits 0', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(0);
    expect(fakeFetch).toHaveBeenCalledWith('http://x/submissions/sub-1/evidence');
    expect(stdoutLines.join('')).toContain('PASS');
  });

  it('prints FAIL and the breakdown (naming the uncovered function) for an uncovered-function submission', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => FAILING_EVIDENCE });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(0);
    const out = stdoutLines.join('');
    expect(out).toContain('FAIL');
    expect(out).toContain('Govern');
  });

  it('reports "no per-check evidence to evaluate" and exits 1 (never attempts --submit) when checks is null', async () => {
    const { io, stderrLines, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ checks: null, frameworkMapping: {} }) });

    const result = await main(
      ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1', '--accreditor-key-id', 'key-1'],
      io,
      { fetchImpl: fakeFetch },
    );

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/no per-check evidence to evaluate/);
    expect(stdoutLines.join('')).not.toContain('Accreditation submitted');
    expect(fakeFetch).toHaveBeenCalledTimes(1); // only the evidence GET, never a POST
  });

  it('exits 1 with a structured error (never a crash) when fetch itself throws', async () => {
    const { io, stderrLines } = makeIO();
    const fakeFetch = vi.fn().mockRejectedValue(new Error('network down'));

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/network down/);
  });

  it('exits 1 with "submission not found" for a 404', async () => {
    const { io, stderrLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/not found/i);
  });

  it('exits 1 (never a crash) when res.json() throws', async () => {
    const { io, stderrLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('bad json');
      },
    });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/could not (be )?parse/i);
  });

  it('exits 1 (never a crash, never a false PASS) when the evidence response body is a literal JSON null', async () => {
    const { io, stderrLines, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => null });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/malformed/i);
    expect(stdoutLines.join('')).not.toContain('PASS');
  });

  it('exits 1 (never a crash, never a false PASS) when the evidence response body is a JSON array', async () => {
    const { io, stderrLines, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/malformed/i);
    expect(stdoutLines.join('')).not.toContain('PASS');
  });

  it('exits 1 (never a crash) when evidence.checks is present but not an array (malformed shape)', async () => {
    const { io, stderrLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ checks: 'not-an-array', frameworkMapping: {} }),
    });

    const result = await main(['evaluate', 'sub-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/malformed/i);
  });

  describe('--submit', () => {
    let tmpHome: string;
    const originalHome = process.env.HOME;

    beforeEach(() => {
      tmpHome = fs.mkdtempSync(path.join(os.tmpdir(), 'accreditor-cli-submit-test-'));
      process.env.HOME = tmpHome;
    });
    afterEach(() => {
      process.env.HOME = originalHome;
      fs.rmSync(tmpHome, { recursive: true, force: true });
    });

    it('exits 1 when --accreditor-key-id is missing', async () => {
      const { io, stderrLines } = makeIO();
      const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(1);
      expect(stderrLines.join('')).toMatch(/--accreditor-key-id/);
    });

    it('exits 1 when --accreditor-id is missing', async () => {
      const { io, stderrLines } = makeIO();
      const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-key-id', 'key-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(1);
      expect(stderrLines.join('')).toMatch(/--accreditor-id/);
    });

    it('exits 1 pointing at `accreditor keygen` when no local accreditor key file exists', async () => {
      const { io, stderrLines } = makeIO();
      const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1', '--accreditor-key-id', 'key-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(1);
      expect(stderrLines.join('')).toMatch(/accreditor keygen/);
    });

    it('golden path: signs the canonical payload, POSTs it, and prints the created accreditation id', async () => {
      const { io: keygenIo } = makeIO();
      await main(['keygen'], keygenIo);

      const { io, stdoutLines } = makeIO();
      const fakeFetch = vi.fn().mockImplementation((url: string) => {
        if (url.endsWith('/evidence')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });
        }
        return Promise.resolve({ ok: true, status: 201, json: async () => ({ id: 'acc-9', verdict: 'pass' }) });
      });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1', '--accreditor-key-id', 'key-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(0);
      expect(fakeFetch).toHaveBeenCalledWith(
        'http://x/submissions/sub-1/accreditations',
        expect.objectContaining({ method: 'POST' }),
      );
      const postCall = fakeFetch.mock.calls.find((c) => c[0] === 'http://x/submissions/sub-1/accreditations');
      const postedBody = JSON.parse(postCall![1].body as string);
      expect(postedBody.accreditorId).toBe('acc-1');
      expect(postedBody.keyId).toBe('key-1');
      expect(postedBody.verdict).toBe('pass');
      expect(typeof postedBody.signature).toBe('string');
      expect(stdoutLines.join('')).toContain('acc-9');
    });

    it('exits 1 (never a fake success) when the POST response body is a JSON array on a 2xx', async () => {
      const { io: keygenIo } = makeIO();
      await main(['keygen'], keygenIo);

      const { io, stdoutLines, stderrLines } = makeIO();
      const fakeFetch = vi.fn().mockImplementation((url: string) => {
        if (url.endsWith('/evidence')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });
        }
        return Promise.resolve({ ok: true, status: 201, json: async () => [] });
      });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1', '--accreditor-key-id', 'key-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(1);
      expect(stderrLines.join('')).toMatch(/unexpected response body|could not be parsed/i);
      expect(stdoutLines.join('')).not.toContain('Accreditation submitted');
    });

    it('exits 1 when the server rejects the accreditation (e.g. 400), surfacing the server\'s reason', async () => {
      const { io: keygenIo } = makeIO();
      await main(['keygen'], keygenIo);

      const { io, stderrLines } = makeIO();
      const fakeFetch = vi.fn().mockImplementation((url: string) => {
        if (url.endsWith('/evidence')) {
          return Promise.resolve({ ok: true, status: 200, json: async () => PASSING_EVIDENCE });
        }
        return Promise.resolve({ ok: false, status: 400, json: async () => ({ message: 'invalid signature' }) });
      });

      const result = await main(
        ['evaluate', 'sub-1', '--api-url', 'http://x', '--submit', '--accreditor-id', 'acc-1', '--accreditor-key-id', 'key-1'],
        io,
        { fetchImpl: fakeFetch },
      );

      expect(result.exitCode).toBe(1);
      expect(stderrLines.join('')).toContain('invalid signature');
    });
  });
});

describe('accreditor verify-accreditation', () => {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519');
  const rawPublicKeyBase64 = Buffer.from(
    (publicKey.export({ format: 'jwk' }) as { x: string }).x,
    'base64url',
  ).toString('base64');
  const fields: CanonicalAccreditationFields = {
    submissionId: '11111111-1111-4111-8111-111111111111',
    profileId: 'nist-owasp-baseline-v1',
    profileVersion: '1',
    verdict: 'pass',
    breakdown: { uncoveredNistFunctions: [], atRiskOwaspIds: [] },
    issuedAt: '2026-08-21T00:00:00.000Z',
  };
  const signature = sign(null, Buffer.from(buildAccreditationCanonicalPayload(fields), 'utf8'), privateKey).toString('base64');
  const validRecord = { ...fields, id: 'acc-1', accreditorId: 'accreditor-1', keyId: 'key-1', signature, publicKey: rawPublicKeyBase64 };
  const tamperedRecord = { ...validRecord, verdict: 'fail' as const };

  it('prints "signature VALID" and exits 0 for a valid accreditation', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => validRecord });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(0);
    expect(fakeFetch).toHaveBeenCalledWith('http://x/accreditations/acc-1');
    expect(stdoutLines.join('')).toContain('signature VALID');
  });

  it('prints "signature INVALID" and exits 1 for a tampered accreditation', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => tamperedRecord });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toContain('signature INVALID');
  });

  it('exits 1 with an actionable error when --api-url is omitted', async () => {
    const { io, stderrLines } = makeIO();
    const result = await main(['verify-accreditation', 'acc-1'], io);
    expect(result.exitCode).toBe(1);
    expect(stderrLines.join('')).toMatch(/--api-url/);
  });

  it('reports INVALID (never a crash) when fetch itself throws', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockRejectedValue(new Error('network down'));

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toContain('signature INVALID');
  });

  it('reports INVALID with "not found" for a 404', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: false, status: 404, json: async () => ({}) });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toMatch(/not found/i);
  });

  it('reports INVALID (never a crash, never a false VALID) when the response body is a literal JSON null', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => null });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    const out = stdoutLines.join('');
    expect(out).toContain('signature INVALID');
    expect(out).not.toContain('signature VALID');
  });

  it('reports INVALID (never a crash, never a false VALID) when the response body is a JSON array', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => [] });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toContain('signature INVALID');
  });

  it('reports INVALID ("unsigned") when the record has no signature or publicKey', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({ ok: true, status: 200, json: async () => ({ ...fields, id: 'acc-1', signature: null, publicKey: null }) });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toMatch(/unsigned/i);
  });

  it('reports INVALID (never a crash) for a malformed/non-base64 publicKey', async () => {
    const { io, stdoutLines } = makeIO();
    const fakeFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      json: async () => ({ ...validRecord, publicKey: 'not-a-valid-key!!' }),
    });

    const result = await main(['verify-accreditation', 'acc-1', '--api-url', 'http://x'], io, { fetchImpl: fakeFetch });

    expect(result.exitCode).toBe(1);
    expect(stdoutLines.join('')).toContain('signature INVALID');
  });
});
