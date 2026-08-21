/**
 * `evaluateProfile` -- pure, deterministic, zero-I/O evaluation of a submission's per-check
 * evidence against an accreditation profile. Operates on the exact shape already returned by
 * `GET /submissions/:id/evidence` (`backend/src/submissions/submission-evidence.service.ts`):
 * `checks[]` (per-check pass/fail) and `frameworkMapping` (per-dimension NIST/OWASP crosswalk,
 * `src/framework-mappings.ts`). Never mutates its inputs; never performs I/O.
 */
import type { AccreditationProfile } from './profiles/nist-owasp-baseline-v1.js';

/** One entry of `evidence.checks[]`, the shape persisted on `Submission.checks`. */
export interface EvidenceCheck {
  id: string;
  dimension: string;
  title?: string;
  points?: number;
  earned?: number;
  passed: boolean;
  evidence?: string;
}

/** One entry of `evidence.frameworkMapping`, keyed by dimension id. Mirrors `FrameworkMapping`. */
export interface FrameworkMappingEntry {
  nistFunctions: string[];
  owaspIds: string[];
}

/** The evidence shape `evaluateProfile` consumes -- a subset of `SubmissionEvidence`. */
export interface ProfileEvidence {
  checks: EvidenceCheck[] | null | undefined;
  frameworkMapping: Record<string, FrameworkMappingEntry>;
}

export interface RequirementCoverage {
  passingCheckIds: string[];
  failingCheckIds: string[];
}

export interface NistFunctionCoverage extends RequirementCoverage {
  covered: boolean;
}

export interface OwaspIdCoverage extends RequirementCoverage {
  atRisk: boolean;
}

export interface EvaluationBreakdown {
  nistFunctions: Record<string, NistFunctionCoverage>;
  owaspIds: Record<string, OwaspIdCoverage>;
  uncoveredNistFunctions: string[];
  atRiskOwaspIds: string[];
}

export interface EvaluationResult {
  verdict: 'pass' | 'fail';
  breakdown: EvaluationBreakdown;
}

/**
 * Evaluates `evidence` against `profile`.
 *
 * Throws a structured `Error` when `evidence.checks` is `null`/`undefined` -- there is nothing to
 * evaluate, and this must fail loud rather than silently return a pass or fail verdict.
 */
export function evaluateProfile(evidence: ProfileEvidence, profile: AccreditationProfile): EvaluationResult {
  if (evidence.checks == null) {
    throw new Error(
      'evaluateProfile: evidence.checks is null/undefined -- no per-check evidence to evaluate ' +
        '(the referenced submission was scored without --json check-level evidence).',
    );
  }

  const checks = evidence.checks;
  const frameworkMapping = evidence.frameworkMapping ?? {};

  // For each NIST function: covered iff at least one check whose dimension is mapped to that
  // function passed. Iterates `checks` in submission order, so output is deterministic for a
  // given input.
  const nistFunctionEntries = profile.nistFunctions.map((fn): [string, NistFunctionCoverage] => {
    const passingCheckIds: string[] = [];
    const failingCheckIds: string[] = [];
    for (const check of checks) {
      if (!frameworkMapping[check.dimension]?.nistFunctions.includes(fn)) continue;
      (check.passed ? passingCheckIds : failingCheckIds).push(check.id);
    }
    return [fn, { covered: passingCheckIds.length > 0, passingCheckIds, failingCheckIds }];
  });

  // Only OWASP ids that actually appear in the crosswalk for a dimension present in this
  // submission's own checks[] are evaluated -- an id with no dimension in scope touching it is
  // not counted as at-risk (there is nothing to be at-risk about).
  const dimensionsInSubmission = new Set(checks.map((check) => check.dimension));
  const owaspIdSet = new Set<string>();
  for (const dimension of dimensionsInSubmission) {
    for (const owaspId of frameworkMapping[dimension]?.owaspIds ?? []) {
      owaspIdSet.add(owaspId);
    }
  }

  // At-risk iff every dimension mapped to this id has zero passing checks -- a complete blind
  // spot, not merely a low score.
  const owaspIdEntries = Array.from(owaspIdSet).map((owaspId): [string, OwaspIdCoverage] => {
    const passingCheckIds: string[] = [];
    const failingCheckIds: string[] = [];
    for (const check of checks) {
      if (!frameworkMapping[check.dimension]?.owaspIds.includes(owaspId)) continue;
      (check.passed ? passingCheckIds : failingCheckIds).push(check.id);
    }
    return [owaspId, { atRisk: passingCheckIds.length === 0, passingCheckIds, failingCheckIds }];
  });

  const uncoveredNistFunctions = nistFunctionEntries.filter(([, coverage]) => !coverage.covered).map(([fn]) => fn);
  const atRiskOwaspIds = owaspIdEntries.filter(([, coverage]) => coverage.atRisk).map(([id]) => id);

  const verdict: 'pass' | 'fail' = uncoveredNistFunctions.length === 0 && atRiskOwaspIds.length === 0 ? 'pass' : 'fail';

  return {
    verdict,
    breakdown: {
      // `Object.fromEntries` uses CreateDataPropertyOrThrow semantics, not bracket assignment --
      // safe even if a key were ever literally "__proto__" (mirrors the discipline already applied
      // in backend/src/accreditation/canonical-accreditation-payload.ts).
      nistFunctions: Object.fromEntries(nistFunctionEntries),
      owaspIds: Object.fromEntries(owaspIdEntries),
      uncoveredNistFunctions,
      atRiskOwaspIds,
    },
  };
}
