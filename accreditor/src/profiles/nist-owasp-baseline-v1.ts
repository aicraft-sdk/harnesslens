/**
 * v1 accreditation profile: `nist-owasp-baseline-v1`.
 *
 * A coverage-completeness criterion against the crosswalk already shipped in
 * `src/framework-mappings.ts` (NIST AI RMF's 4 functions, OWASP Agentic AI
 * Top 10's ASI01-ASI10 ids) -- not a score threshold. See
 * docs/plans/2026-08-21-formal-certification-design.md, "What A Real
 * Accredited Pass/Fail Verdict Means Here" for the full rationale.
 *
 * Ships as a versioned, immutable data document. Future profiles are an
 * explicit, additive extension point (a new module + new `id`), never a
 * mutation of an existing profile's already-issued verdicts (Durable
 * Decision 5, plan doc).
 */

/** The 4 NIST AI RMF 1.0 functions, mirrored from `src/framework-mappings.ts`'s `NistAiRmfFunction`. */
export type NistAiRmfFunction = 'Govern' | 'Map' | 'Measure' | 'Manage';

export interface AccreditationProfile {
  readonly id: string;
  readonly version: string;
  /** NIST AI RMF functions that must be covered by at least one passing check for a `pass` verdict. */
  readonly nistFunctions: readonly NistAiRmfFunction[];
}

export const nistOwaspBaselineV1: AccreditationProfile = {
  id: 'nist-owasp-baseline-v1',
  version: '1',
  nistFunctions: ['Govern', 'Map', 'Measure', 'Manage'],
};
