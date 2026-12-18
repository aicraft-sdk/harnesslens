import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { runAudit } from '../../api.js';
import { createScanContext } from '../../scan.js';
import { readPolicyFrontmatter, shieldChecks } from './checks.js';
import { shieldPack } from './index.js';

const POLICY = `---
name: demo-agent
version: "1.2.0"
description: test policy
---

## Threats
`;

let dir: string;

function write(rel: string, content: string): void {
  const full = path.join(dir, rel);
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content);
}

function run(id: string) {
  const check = shieldChecks.find((c) => c.id === id);
  if (!check) throw new Error(`check ${id} not found`);
  return check.run(createScanContext(dir));
}

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'harnesslens-shield-'));
});

afterEach(() => {
  fs.rmSync(dir, { recursive: true, force: true });
});

describe('readPolicyFrontmatter', () => {
  it('reads quoted and unquoted name/version', () => {
    expect(readPolicyFrontmatter(POLICY)).toEqual({ name: 'demo-agent', version: '1.2.0' });
  });

  it('handles CRLF and a BOM', () => {
    expect(readPolicyFrontmatter('\uFEFF---\r\nname: a\r\nversion: 1\r\n---\r\n')).toEqual({ name: 'a', version: '1' });
  });

  it('returns undefined without frontmatter', () => {
    expect(readPolicyFrontmatter('# SHIELD\n')).toBeUndefined();
  });
});

describe('SHD-01 — SHIELD runtime policy declared', () => {
  it('fails with no policy file', () => {
    const outcome = run('SHD-01');
    expect(outcome.passed).toBe(false);
    expect(outcome.evidence).toMatch(/No SHIELD\.md/);
  });

  it('fails when frontmatter lacks a version', () => {
    write('SHIELD.md', '---\nname: x\n---\n');
    expect(run('SHD-01').passed).toBe(false);
  });

  it('passes for root SHIELD.md and named policies under policies/', () => {
    write('policies/SHIELD.fraud-prevention.md', POLICY);
    const outcome = run('SHD-01');
    expect(outcome.passed).toBe(true);
    expect(outcome.evidence).toContain('policies/SHIELD.fraud-prevention.md (demo-agent@1.2.0)');
  });

  it('ignores SHIELD.md files nested elsewhere (e.g. vendored templates)', () => {
    write('templates/shield/SHIELD.soc2.md', POLICY);
    expect(run('SHD-01').passed).toBe(false);
  });
});

describe('SHD-02 — compiled policy present and in sync', () => {
  it('fails when there is no compiled artifact', () => {
    write('SHIELD.md', POLICY);
    expect(run('SHD-02').evidence).toMatch(/No compiled shield\.policy\.json/);
  });

  it('fails when the compiled metadata is stale', () => {
    write('SHIELD.md', POLICY);
    write('policies/shield.policy.json', JSON.stringify({ metadata: { name: 'demo-agent', version: '1.1.0' } }));
    const outcome = run('SHD-02');
    expect(outcome.passed).toBe(false);
    expect(outcome.evidence).toContain('demo-agent@1.1.0');
  });

  it('passes when the compiled metadata matches, and says it did not recompile', () => {
    write('SHIELD.md', POLICY);
    write('policies/shield.policy.json', JSON.stringify({ metadata: { name: 'demo-agent', version: '1.2.0' } }));
    const outcome = run('SHD-02');
    expect(outcome.passed).toBe(true);
    expect(outcome.evidence).toMatch(/not recompiled/);
  });

  it('fails without throwing on malformed compiled JSON', () => {
    write('SHIELD.md', POLICY);
    write('shield.policy.json', '{ nope');
    expect(run('SHD-02').passed).toBe(false);
  });
});

describe('SHD-03 — compilation validated in CI', () => {
  it('passes when a GitHub workflow runs shield-compiler', () => {
    write('.github/workflows/policy.yml', 'steps:\n  - run: npx shield-compiler --input SHIELD.md --validate-only\n');
    expect(run('SHD-03').passed).toBe(true);
  });

  it('passes for the umbrella CLI in a Jenkinsfile', () => {
    write('Jenkinsfile', "sh 'node packages/cli/shield.js compile --input ./SHIELD.md'");
    expect(run('SHD-03').passed).toBe(true);
  });

  it('fails when CI exists but never compiles the policy', () => {
    write('.github/workflows/ci.yml', 'steps:\n  - run: npm test\n');
    expect(run('SHD-03').evidence).toMatch(/None of 1 CI file/);
  });
});

describe('SHD-04 — MCP tool manifests attested', () => {
  it('passes trivially with no MCP servers', () => {
    expect(run('SHD-04').evidence).toMatch(/nothing to attest/);
  });

  it('fails when servers exist but no attestation store does', () => {
    write('.mcp.json', JSON.stringify({ mcpServers: { db: { command: 'x' } } }));
    expect(run('SHD-04').evidence).toMatch(/no mcp-tool-attestations\.json/);
  });

  it('names the servers that are not attested', () => {
    write('.mcp.json', JSON.stringify({ mcpServers: { db: { command: 'x' }, web: { url: 'https://x' } } }));
    write('policies/mcp-tool-attestations.json', JSON.stringify({ db: { signature: 'abc' } }));
    const outcome = run('SHD-04');
    expect(outcome.passed).toBe(false);
    expect(outcome.evidence).toBe('Not attested: web.');
  });

  it('passes when every server is attested', () => {
    write('.mcp.json', JSON.stringify({ mcpServers: { db: { command: 'x' } } }));
    write('policies/mcp-tool-attestations.json', JSON.stringify({ db: { signature: 'abc' } }));
    expect(run('SHD-04').passed).toBe(true);
  });
});

describe('SHD-05 — audit log wired in', () => {
  it('passes on a @shieldhq/audit-log dependency in a workspace package', () => {
    write('apps/agent/package.json', JSON.stringify({ dependencies: { '@shieldhq/audit-log': '^0.1.0' } }));
    expect(run('SHD-05').passed).toBe(true);
  });

  it('passes when an env template provisions the HMAC key', () => {
    write('.env.example', 'SHIELD_AUDIT_HMAC_KEY=\n');
    expect(run('SHD-05').evidence).toContain('.env.example');
  });

  it('fails when neither signal is present', () => {
    write('package.json', JSON.stringify({ dependencies: { express: '1' } }));
    expect(run('SHD-05').passed).toBe(false);
  });
});

describe('shield pack wiring', () => {
  it('is enabled by "shield": true and scores into its own dimension', async () => {
    write('SHIELD.md', POLICY);
    const report = await runAudit({ root: dir, config: { packs: { core: true, shield: true } } });
    const dim = report.dimensions.find((d) => d.id === 'runtime-governance');
    expect(dim).toBeDefined();
    expect(dim?.max).toBe(shieldPack.checks.reduce((sum, c) => sum + c.points, 0));
    expect(report.frameworkMapping['runtime-governance']).toEqual({
      nistFunctions: ['Govern', 'Manage'],
      owaspIds: ['ASI02', 'ASI04', 'ASI09'],
    });
  });

  it('stays out of the default runAudit composition', async () => {
    const report = await runAudit({ root: dir });
    expect(report.dimensions.some((d) => d.id === 'runtime-governance')).toBe(false);
  });
});
