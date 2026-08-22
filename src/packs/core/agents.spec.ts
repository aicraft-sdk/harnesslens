import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../../scan.js';
import { agentChecks } from './agents.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.resolve(__dirname, '../../../test/fixtures');

function checkById(id: string) {
  const check = agentChecks.find((c) => c.id === id);
  if (!check) throw new Error(`fixture assumption broken: check ${id} not found`);
  return check;
}

describe('AGT-01 — plugin-manifest-anchored subagents', () => {
  // plugin-manifest-as-root's fixture only ships a skills/ artifact under its anchor (see
  // skills.spec.ts) — the as-root scan-root shape is proven end-to-end via SKL-01 instead, since
  // this fixture has no agents/ directory anywhere.

  it('passes when the plugin is nested inside a larger repo', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    expect(checkById('AGT-01').run(ctx).passed).toBe(true);
  });
});

describe('AGT-02 — plugin-anchored subagent frontmatter', () => {
  it('the nested fixture agent declares valid name/description frontmatter', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    expect(checkById('AGT-02').run(ctx).passed).toBe(true);
  });
});
