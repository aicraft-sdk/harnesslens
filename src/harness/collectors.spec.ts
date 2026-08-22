import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../scan.js';
import { collectHookConfigs, collectSkills, collectSubagents, detectHarnesses } from './collectors.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.resolve(__dirname, '../../test/fixtures');

describe('collectors.ts — merges PATH_SPECS results with plugin-manifest-anchored results', () => {
  it('collectSkills finds a plugin-anchored skill when the plugin bundle is the scan root', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    const skills = collectSkills(ctx);
    expect(skills.map((s) => s.path)).toContain('skills/example-skill/SKILL.md');
  });

  it('collectSubagents finds a plugin-anchored agent when nested inside a larger repo', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    const agents = collectSubagents(ctx);
    expect(agents.map((a) => a.path)).toContain('third-party/some-plugin/agents/example-agent.md');
  });

  it('collectHookConfigs finds an anchored hooks.json', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    expect(collectHookConfigs(ctx).map((h) => h.path)).toContain('hooks.json');
  });

  it('detectHarnesses includes claude-code-plugin when a plugin.json anchor exists', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    expect(detectHarnesses(ctx)).toContain('claude-code-plugin');
  });

  it('does not change collectSkills output for a repo with no .claude-plugin anywhere (level-2)', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'level-2'));
    const before = collectSkills(ctx).map((s) => s.path);
    expect(before).toEqual(before.slice().sort((a, b) => a.localeCompare(b))); // unchanged shape/order
    expect(before.every((p) => !p.includes('.claude-plugin'))).toBe(true);
  });
});
