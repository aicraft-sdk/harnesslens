/**
 * Detects the actual, generic Claude Code plugin package format
 * (`.claude-plugin/plugin.json` anchor + sibling bare `skills/`, `agents/`,
 * `hooks.json`/`hooks/hooks.json` directories) — independent of scan-root
 * shape. See docs/plans/2026-08-21-plugin-shaped-repo-detection-design.md.
 *
 * Deliberately does NOT interpolate a discovered anchor path into a
 * `RegExp` — anchor directory names are untrusted, arbitrary strings and
 * may contain regex metacharacters. All matching below is plain string
 * prefix/suffix comparison.
 */
import type { ScanContext } from '../types.js';

const MANIFEST_SUFFIX = '/.claude-plugin/plugin.json';
const MANIFEST_RE = /(^|\/)\.claude-plugin\/plugin\.json$/;

export interface PluginManifestAnchor {
  manifestPath: string;
  /** Repo-relative directory containing `.claude-plugin/`; '' if the plugin.json sits at the scan root. */
  root: string;
}

export function findClaudeCodePluginAnchors(ctx: ScanContext): PluginManifestAnchor[] {
  const anchors: PluginManifestAnchor[] = [];
  for (const manifestPath of ctx.matching(MANIFEST_RE)) {
    const root =
      manifestPath === '.claude-plugin/plugin.json'
        ? ''
        : manifestPath.endsWith(MANIFEST_SUFFIX)
          ? manifestPath.slice(0, -MANIFEST_SUFFIX.length)
          : null;
    if (root === null) continue; // defensive; MANIFEST_RE guarantees one of the two shapes above
    anchors.push({ manifestPath, root });
  }
  return anchors.sort((a, b) => a.root.localeCompare(b.root));
}
