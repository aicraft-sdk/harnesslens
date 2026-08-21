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
import type { HarnessArtifact } from './collectors.js';
import type { ToolId } from './registry.js';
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

// `registry.ts`'s `ToolId` union does not include `'claude-code-plugin'` yet — that addition is
// Task 2.1 (Phase 2), explicitly out of Phase 1's scope (Phase 1 does not modify registry.ts).
// This module is written as a pure function of `ScanContext` per Phase 1's exit criteria, so the
// literal is asserted through `unknown` here rather than widening `ToolId` early; Task 2.1 makes
// this assertion accurate, not just silence an error.
const CLAUDE_CODE_PLUGIN_TOOL_ID = 'claude-code-plugin' as unknown as ToolId;

function joinAnchor(root: string, rest: string): string {
  return root === '' ? rest : `${root}/${rest}`;
}

export function collectClaudeCodePluginArtifacts(
  ctx: ScanContext,
  kind: 'skills' | 'subagents' | 'hooks',
): HarnessArtifact[] {
  const out: HarnessArtifact[] = [];
  for (const { root } of findClaudeCodePluginAnchors(ctx)) {
    if (kind === 'skills') {
      const prefix = joinAnchor(root, 'skills/');
      for (const f of ctx.files) {
        if (f.startsWith(prefix) && f.endsWith('/SKILL.md')) {
          out.push({ path: f, toolId: CLAUDE_CODE_PLUGIN_TOOL_ID, kind: 'skills' });
        }
      }
    } else if (kind === 'subagents') {
      const prefix = joinAnchor(root, 'agents/');
      for (const f of ctx.files) {
        if (f.startsWith(prefix) && f.endsWith('.md') && !f.slice(prefix.length).includes('/')) {
          out.push({ path: f, toolId: CLAUDE_CODE_PLUGIN_TOOL_ID, kind: 'subagents' });
        }
      }
    } else {
      const flat = joinAnchor(root, 'hooks.json');
      const nested = joinAnchor(root, 'hooks/hooks.json');
      if (ctx.has(flat)) out.push({ path: flat, toolId: CLAUDE_CODE_PLUGIN_TOOL_ID, kind: 'hooks' });
      else if (ctx.has(nested)) out.push({ path: nested, toolId: CLAUDE_CODE_PLUGIN_TOOL_ID, kind: 'hooks' });
    }
  }
  return out.sort((a, b) => a.path.localeCompare(b.path));
}
