import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../scan.js';
import { collectClaudeCodePluginArtifacts, findClaudeCodePluginAnchors } from './plugin-manifest.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES_ROOT = path.resolve(__dirname, '../../test/fixtures');

describe('findClaudeCodePluginAnchors', () => {
  it('finds a plugin.json anchor at the scan root itself', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    const anchors = findClaudeCodePluginAnchors(ctx);
    expect(anchors).toEqual([{ manifestPath: '.claude-plugin/plugin.json', root: '' }]);
  });

  it('finds a nested plugin.json anchor at an arbitrary depth (not just tools/*/plugins/*)', () => {
    // Note: uses 'third-party/some-plugin' rather than the plan's literal 'vendor/some-plugin'
    // path — 'vendor' is a directory name scan.ts's SKIP_DIRS blanket-excludes (confirmed
    // empirically: the scanner returns zero files under a 'vendor/' root), so a fixture using
    // that name would be invisible to the walker regardless of this module's correctness.
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    const anchors = findClaudeCodePluginAnchors(ctx);
    expect(anchors).toEqual([
      {
        manifestPath: 'third-party/some-plugin/.claude-plugin/plugin.json',
        root: 'third-party/some-plugin',
      },
    ]);
  });

  it('returns an empty array when no .claude-plugin/plugin.json exists', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'level-0'));
    expect(findClaudeCodePluginAnchors(ctx)).toEqual([]);
  });

  it('handles a plugin root whose directory name contains regex metacharacters safely', () => {
    // fixture directory name deliberately includes a '+' — proves the implementation never
    // interpolates the discovered anchor path into a `new RegExp(...)`.
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-metachar'));
    const anchors = findClaudeCodePluginAnchors(ctx);
    expect(anchors).toEqual([
      { manifestPath: 'plugins/foo+bar/.claude-plugin/plugin.json', root: 'plugins/foo+bar' },
    ]);
  });
});

describe('collectClaudeCodePluginArtifacts', () => {
  it('finds skills anchored under a root-level plugin.json (scan root IS the plugin)', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    const skills = collectClaudeCodePluginArtifacts(ctx, 'skills');
    expect(skills.map((s) => s.path)).toEqual(['skills/example-skill/SKILL.md']);
    expect(skills[0]!.toolId).toBe('claude-code-plugin');
  });

  it('finds subagents anchored under a nested plugin.json', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    const agents = collectClaudeCodePluginArtifacts(ctx, 'subagents');
    expect(agents.map((a) => a.path)).toEqual(['third-party/some-plugin/agents/example-agent.md']);
  });

  it('finds hooks.json directly under the anchor', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-as-root'));
    const hooks = collectClaudeCodePluginArtifacts(ctx, 'hooks');
    expect(hooks.map((h) => h.path)).toEqual(['hooks.json']);
  });

  it('finds hooks/hooks.json when hooks.json itself is absent', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-nested'));
    const hooks = collectClaudeCodePluginArtifacts(ctx, 'hooks');
    expect(hooks.map((h) => h.path)).toEqual(['third-party/some-plugin/hooks/hooks.json']);
  });

  it('does not false-positive on an unrelated skills/ directory with no plugin.json anchor', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'level-2')); // has .cursor/skills, no .claude-plugin
    expect(collectClaudeCodePluginArtifacts(ctx, 'skills')).toEqual([]);
  });

  it('never constructs a RegExp from the anchor path (metachar-safe)', () => {
    const ctx = createScanContext(path.join(FIXTURES_ROOT, 'plugin-manifest-metachar'));
    const skills = collectClaudeCodePluginArtifacts(ctx, 'skills');
    expect(skills.map((s) => s.path)).toEqual(['plugins/foo+bar/skills/example-skill/SKILL.md']);
  });
});
