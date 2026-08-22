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
  it('passes when the plugin is nested inside a larger repo', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    expect(checkById('AGT-01').run(ctx).passed).toBe(true);
  });

  it('passes when the plugin bundle itself is the scan root', () => {
    // plugin-manifest-as-root now ships agents/example-agent.md (added to close the
    // root === '' coverage gap at the harness/plugin-manifest.spec.ts unit level — see that
    // file's 'finds subagents anchored under a root-level plugin.json' test), so this scan-root
    // shape is now also proven end-to-end through the AGT-01 check, not just via SKL-01.
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    expect(checkById('AGT-01').run(ctx).passed).toBe(true);
  });
});

describe('AGT-02 — plugin-anchored subagent frontmatter', () => {
  it('the nested fixture agent declares valid name/description frontmatter', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    expect(checkById('AGT-02').run(ctx).passed).toBe(true);
  });
});
