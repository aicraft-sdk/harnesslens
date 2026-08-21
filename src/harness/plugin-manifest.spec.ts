import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { createScanContext } from '../scan.js';
import { findClaudeCodePluginAnchors } from './plugin-manifest.js';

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
