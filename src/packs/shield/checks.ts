/**
 * Static SHIELD adoption checks (SHIELD productization roadmap, Stage 0).
 *
 * harnesslens answers "is this repo *set up* for an AI agent?"; SHIELD
 * answers "what may the agent do at the moment it calls a tool?". These
 * checks detect, from the filesystem alone, whether a repo has wired in that
 * runtime layer: a declared SHIELD.md policy, its compiled artifact kept in
 * sync, compilation validated in CI, MCP tool manifests attested, and the
 * tamper-evident audit log configured.
 *
 * Same rules as every other pack: deterministic, no network, no process
 * spawning. "Compiles cleanly" is therefore approximated by "a compiled
 * shield.policy.json exists and its metadata matches the declared policy",
 * and the evidence strings say so rather than implying a recompile.
 */

import { defineCheck } from '../../define.js';
import { mcpConfigPaths } from '../../harness/mcp.js';
import type { Check, ScanContext } from '../../types.js';
import { safeJsonParse } from '../../util.js';

export const SHIELD_DIMENSION_ID = 'runtime-governance';

const POLICY_FILE_RE = /^(?:policies\/)?SHIELD(?:\.[A-Za-z0-9_-]+)?\.md$/;
const COMPILED_POLICY_RE = /(^|\/)shield\.policy\.json$/;
const ATTESTATION_STORE_RE = /(^|\/)mcp-tool-attestations\.json$/;
const CI_FILE_RE = /^(?:\.github\/workflows\/[^/]+\.ya?ml|\.gitlab-ci\.yml|\.circleci\/config\.yml|(?:[^/]+\/)*Jenkinsfile[^/]*)$/;
const CI_COMPILE_RE = /\bshield-compiler\b|\bshield(?:\.js)?\s+compile\b|\bcompiler:(?:compile|validate)\b/;
const AUDIT_PACKAGE = '@shieldhq/audit-log';
const AUDIT_ENV_VAR = 'SHIELD_AUDIT_HMAC_KEY';
const AUDIT_ENV_FILE_RE = /^(?:\.env\.(?:example|sample|template)|(?:[^/]+\/)*docker-compose[^/]*\.ya?ml|compose\.ya?ml)$/;

export interface DeclaredPolicy {
  path: string;
  name?: string;
  version?: string;
}

function unquote(value: string): string {
  const trimmed = value.trim();
  const quoted = /^(["'])(.*)\1$/.exec(trimmed);
  return quoted ? quoted[2] : trimmed;
}

/** Minimal YAML-frontmatter reader: top-level `name:` / `version:` scalars only. */
export function readPolicyFrontmatter(content: string): { name?: string; version?: string } | undefined {
  const normalized = content.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  if (!normalized.startsWith('---\n')) return undefined;
  const end = normalized.indexOf('\n---', 4);
  if (end === -1) return undefined;
  const out: { name?: string; version?: string } = {};
  for (const line of normalized.slice(4, end).split('\n')) {
    const m = /^(name|version):\s*(.+)$/.exec(line);
    if (m) out[m[1] as 'name' | 'version'] = unquote(m[2]);
  }
  return out;
}

export function declaredPolicies(ctx: ScanContext): DeclaredPolicy[] {
  return ctx.files
    .filter((f) => POLICY_FILE_RE.test(f))
    .map((f) => ({ path: f, ...(readPolicyFrontmatter(ctx.read(f) ?? '') ?? {}) }));
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** Server ids declared across every MCP config the core harness detection knows about. */
function mcpServerIds(ctx: ScanContext): { ids: string[]; files: string[] } {
  const ids = new Set<string>();
  const files = mcpConfigPaths(ctx);
  for (const file of files) {
    const parsed = safeJsonParse(ctx.read(file) ?? '');
    if (!isRecord(parsed)) continue;
    for (const key of ['mcpServers', 'servers']) {
      const servers = parsed[key];
      if (isRecord(servers)) for (const id of Object.keys(servers)) ids.add(id);
    }
  }
  return { ids: [...ids].sort(), files };
}

function dependsOn(pkgJson: unknown, name: string): boolean {
  if (!isRecord(pkgJson)) return false;
  return ['dependencies', 'devDependencies', 'optionalDependencies', 'peerDependencies'].some((field) => {
    const deps = pkgJson[field];
    return isRecord(deps) && Object.prototype.hasOwnProperty.call(deps, name);
  });
}

export const shieldChecks: Check[] = [
  defineCheck({
    id: 'SHD-01',
    dimension: SHIELD_DIMENSION_ID,
    title: 'SHIELD runtime policy declared',
    points: 3,
    remediation:
      'Declare what the agent may and may not do at runtime in a SHIELD.md (YAML frontmatter with name and version, then threats and default behavior).',
    run(ctx) {
      const policies = declaredPolicies(ctx);
      if (policies.length === 0) {
        return { passed: false, evidence: 'No SHIELD.md (or SHIELD.<name>.md) at the repository root or in policies/.' };
      }
      const valid = policies.filter((p) => p.name && p.version);
      if (valid.length === 0) {
        return {
          passed: false,
          evidence: `${policies.map((p) => p.path).join(', ')}: no YAML frontmatter with both name and version.`,
        };
      }
      return {
        passed: true,
        evidence: valid.map((p) => `${p.path} (${p.name}@${p.version})`).join(', '),
      };
    },
  }),
  defineCheck({
    id: 'SHD-02',
    dimension: SHIELD_DIMENSION_ID,
    title: 'Compiled SHIELD policy present and in sync',
    points: 3,
    remediation:
      'Compile the SHIELD.md with shield-compiler and commit shield.policy.json, recompiling whenever the policy name or version changes.',
    run(ctx) {
      const declared = declaredPolicies(ctx).filter((p) => p.name && p.version);
      if (declared.length === 0) {
        return { passed: false, evidence: 'No declared SHIELD.md with name and version to compile.' };
      }
      const compiled = ctx.files.filter((f) => COMPILED_POLICY_RE.test(f));
      if (compiled.length === 0) {
        return { passed: false, evidence: 'No compiled shield.policy.json found.' };
      }
      const mismatches: string[] = [];
      for (const file of compiled) {
        const parsed = safeJsonParse(ctx.read(file) ?? '');
        const meta = isRecord(parsed) && isRecord(parsed.metadata) ? parsed.metadata : undefined;
        if (!meta) {
          mismatches.push(`${file} has no metadata object`);
          continue;
        }
        const match = declared.find((p) => p.name === meta.name && p.version === meta.version);
        if (match) {
          return {
            passed: true,
            evidence: `${file} matches ${match.path} (${match.name}@${match.version}); presence and metadata checked, not recompiled.`,
          };
        }
        mismatches.push(`${file} is ${String(meta.name)}@${String(meta.version)}`);
      }
      return {
        passed: false,
        evidence: `Compiled policy out of sync with declared ${declared.map((p) => `${p.name}@${p.version}`).join(', ')}: ${mismatches.join('; ')}.`,
      };
    },
  }),
  defineCheck({
    id: 'SHD-03',
    dimension: SHIELD_DIMENSION_ID,
    title: 'SHIELD policy compilation validated in CI',
    points: 2,
    remediation:
      'Run shield-compiler (e.g. with --validate-only) in CI so a broken or stale policy fails the build instead of reaching runtime.',
    run(ctx) {
      const ciFiles = ctx.files.filter((f) => CI_FILE_RE.test(f));
      const hit = ciFiles.find((f) => CI_COMPILE_RE.test(ctx.read(f) ?? ''));
      if (hit) return { passed: true, evidence: `${hit} runs the SHIELD compiler.` };
      return {
        passed: false,
        evidence:
          ciFiles.length === 0
            ? 'No CI configuration found.'
            : `None of ${ciFiles.length} CI file(s) run shield-compiler / shield compile.`,
      };
    },
  }),
  defineCheck({
    id: 'SHD-04',
    dimension: SHIELD_DIMENSION_ID,
    title: 'MCP server tool manifests attested',
    points: 2,
    remediation:
      'Attest every MCP server the agent uses with shield-mcp-attest so tool-manifest changes (rug pulls, poisoned tools) are blocked at session start.',
    run(ctx) {
      const { ids, files } = mcpServerIds(ctx);
      if (ids.length === 0) {
        return { passed: true, evidence: 'No MCP servers configured (nothing to attest).' };
      }
      const stores = ctx.files.filter((f) => ATTESTATION_STORE_RE.test(f));
      const attested = new Set<string>();
      for (const store of stores) {
        const parsed = safeJsonParse(ctx.read(store) ?? '');
        if (isRecord(parsed)) for (const id of Object.keys(parsed)) attested.add(id);
      }
      const missing = ids.filter((id) => !attested.has(id));
      if (missing.length === 0) {
        return { passed: true, evidence: `All ${ids.length} MCP server(s) from ${files.join(', ')} attested in ${stores.join(', ')}.` };
      }
      return {
        passed: false,
        evidence:
          stores.length === 0
            ? `${ids.length} MCP server(s) configured in ${files.join(', ')} but no mcp-tool-attestations.json found.`
            : `Not attested: ${missing.join(', ')}.`,
      };
    },
  }),
  defineCheck({
    id: 'SHD-05',
    dimension: SHIELD_DIMENSION_ID,
    title: 'Tamper-evident agent audit log wired in',
    points: 2,
    remediation: `Record agent decisions in SHIELD's hash-chained audit log: depend on ${AUDIT_PACKAGE} and provision ${AUDIT_ENV_VAR}.`,
    run(ctx) {
      const pkg = ctx.files
        .filter((f) => f === 'package.json' || f.endsWith('/package.json'))
        .find((f) => dependsOn(safeJsonParse(ctx.read(f) ?? ''), AUDIT_PACKAGE));
      if (pkg) return { passed: true, evidence: `${pkg} depends on ${AUDIT_PACKAGE}.` };
      const envFile = ctx.files
        .filter((f) => AUDIT_ENV_FILE_RE.test(f) || CI_FILE_RE.test(f))
        .find((f) => (ctx.read(f) ?? '').includes(AUDIT_ENV_VAR));
      if (envFile) return { passed: true, evidence: `${envFile} provisions ${AUDIT_ENV_VAR}.` };
      return {
        passed: false,
        evidence: `No dependency on ${AUDIT_PACKAGE} and no ${AUDIT_ENV_VAR} in env templates, compose or CI files.`,
      };
    },
  }),
];
