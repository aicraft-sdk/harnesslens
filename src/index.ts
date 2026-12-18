// Public API — Phase 1: ported core scoring engine + `core` check pack.
// Phase 2: config-driven pack composition (`composeRegistry`, `runAudit`).
// Phase 3: the `ai-craft` company check pack (craftflow-plugin detection,
// NX/changesets/governance/spec-traceability, hygiene templates).
// Phase 4: `harnesslens` CLI (`src/cli.ts`, `bin` entry), GitHub Action
// (`action/action.yml`), and the standalone multi-repo runner below. This
// closes docs/ai/specs/0011-harness-audit.md's scope.

export type {
  Check,
  CheckOutcome,
  CheckPack,
  CheckResult,
  CoreDimensionId,
  DimensionId,
  DimensionInfo,
  DimensionScore,
  LevelInfo,
  LevelRequirementSpec,
  Report,
  ScanContext,
  ScoreSnapshot,
} from './types.js';
export { DIMENSIONS } from './types.js';

export { defineCheck, definePack } from './define.js';

export type { CheckOverride, ComposeRegistryOptions, ComposedRegistry } from './registry.js';
export { composeRegistry } from './registry.js';

export type { CreateScanOptions, ScanOverlay } from './scan.js';
export { createScanContext } from './scan.js';

export type { ExtraRootEntry, GateMode, ResolvedScanConfig, ScopeFlag } from './scan-config.js';
export { DEFAULT_SCAN_CONFIG } from './scan-config.js';

export type { CheckOverrideEntry, HarnessAuditConfig } from './config.js';
export {
  CONFIG_FILE_NAME,
  LEGACY_CONFIG_FILE_NAME,
  loadHarnessAuditConfigFile,
  resolveScanConfig,
  validateHarnessAuditConfig,
} from './config.js';

export {
  buildReport,
  buildReportFromContext,
  buildReportFromScanContext,
  DEFAULT_LEVEL_REQUIREMENTS,
  DEFAULT_REGISTRY,
  DOCS_BASE_URL,
  LEVEL_NAMES,
  LEVEL_REQUIREMENTS,
  TOOL_VERSION,
} from './score.js';

export type { FrameworkMapping, NistAiRmfFunction } from './framework-mappings.js';
export { FRAMEWORK_MAPPINGS, FRAMEWORK_MAPPING_VERSION, getFrameworkMapping } from './framework-mappings.js';

export { ALL_CHECKS, corePack } from './packs/core/index.js';

export { AI_CRAFT_CHECKS, aiCraftPack, COMPANY_DIMENSION } from './packs/ai-craft/index.js';
export { SHIELD_CHECKS, SHIELD_DIMENSION, shieldPack } from './packs/shield/index.js';

export type { RunAuditOptions } from './api.js';
export { runAudit } from './api.js';

export { renderBadge } from './report/badge.js';
export { renderMarkdown } from './report/markdown.js';
export { renderTerminal } from './report/terminal.js';

export type { ToolId, HarnessKind, PathSpec } from './harness/registry.js';
export { toolDisplayName } from './harness/registry.js';
export type { HarnessArtifact } from './harness/collectors.js';
export { detectHarnesses } from './harness/collectors.js';

export type { MultiRepoReport, MultiRepoRollup, RepoAuditResult, RepoEntry } from './multi-repo.js';
export { loadRepoManifest, runMultiRepoAudit } from './multi-repo.js';
