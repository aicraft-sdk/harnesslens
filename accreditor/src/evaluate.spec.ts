import { describe, expect, test } from 'vitest';
import { evaluateProfile } from './evaluate.js';
import { nistOwaspBaselineV1 } from './profiles/nist-owasp-baseline-v1.js';

describe('evaluateProfile', () => {
  test('golden path: all 4 NIST functions covered, zero at-risk OWASP ids -> verdict pass', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'skills-1', dimension: 'skills', passed: true },
        { id: 'sensors-1', dimension: 'sensors', passed: true },
        { id: 'ci-1', dimension: 'ci', passed: true },
        { id: 'hygiene-1', dimension: 'hygiene', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        skills: { nistFunctions: ['Map', 'Manage'], owaspIds: ['ASI02', 'ASI05'] },
        sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
        ci: { nistFunctions: ['Measure', 'Manage'], owaspIds: ['ASI04', 'ASI08'] },
        hygiene: { nistFunctions: ['Govern', 'Manage'], owaspIds: ['ASI03'] },
      },
    };

    const result = evaluateProfile(evidence, nistOwaspBaselineV1);

    expect(result.verdict).toBe('pass');
    expect(result.breakdown.uncoveredNistFunctions).toEqual([]);
    expect(result.breakdown.atRiskOwaspIds).toEqual([]);
  });

  test('exactly one NIST function has zero passing checks among its mapped dimensions -> verdict fail, breakdown names it', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'skills-1', dimension: 'skills', passed: true },
        // 'sensors' is the only dimension mapped to 'Measure', and its check fails.
        { id: 'sensors-1', dimension: 'sensors', passed: false },
        { id: 'hygiene-1', dimension: 'hygiene', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        skills: { nistFunctions: ['Map', 'Manage'], owaspIds: ['ASI02', 'ASI05'] },
        sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
        hygiene: { nistFunctions: ['Govern', 'Manage'], owaspIds: ['ASI03'] },
      },
    };

    const result = evaluateProfile(evidence, nistOwaspBaselineV1);

    expect(result.verdict).toBe('fail');
    expect(result.breakdown.uncoveredNistFunctions).toEqual(['Measure']);
    expect(result.breakdown.nistFunctions['Measure']).toEqual({
      covered: false,
      passingCheckIds: [],
      failingCheckIds: ['sensors-1'],
    });
  });

  test('exactly one OWASP id has zero passing checks among every dimension mapped to it -> verdict fail, breakdown names it', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'skills-1', dimension: 'skills', passed: true },
        { id: 'sensors-1', dimension: 'sensors', passed: true },
        // 'ci' is the only dimension mapped to 'ASI04', and its check fails.
        { id: 'ci-1', dimension: 'ci', passed: false },
        { id: 'hygiene-1', dimension: 'hygiene', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        skills: { nistFunctions: ['Map', 'Manage'], owaspIds: ['ASI02', 'ASI05'] },
        sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
        ci: { nistFunctions: ['Measure', 'Manage'], owaspIds: ['ASI04', 'ASI08'] },
        hygiene: { nistFunctions: ['Govern', 'Manage'], owaspIds: ['ASI03'] },
      },
    };

    const result = evaluateProfile(evidence, nistOwaspBaselineV1);

    expect(result.verdict).toBe('fail');
    expect(result.breakdown.atRiskOwaspIds).toEqual(['ASI04']);
    expect(result.breakdown.owaspIds['ASI04']).toEqual({
      atRisk: true,
      passingCheckIds: [],
      failingCheckIds: ['ci-1'],
    });
    // ASI08 is mapped from both 'sensors' (passing) and 'ci' (failing) -- one passing check is
    // enough to not be at-risk.
    expect(result.breakdown.owaspIds['ASI08']).toEqual({
      atRisk: false,
      passingCheckIds: ['sensors-1'],
      failingCheckIds: ['ci-1'],
    });
    // All 4 NIST functions remain covered by other dimensions -- only the OWASP dimension fails.
    expect(result.breakdown.uncoveredNistFunctions).toEqual([]);
  });

  test('sensitivity: flipping the single check that is the sole coverage for a function flips the verdict fail -> pass', () => {
    const frameworkMapping = {
      context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
      skills: { nistFunctions: ['Map', 'Manage'], owaspIds: ['ASI02', 'ASI05'] },
      // 'sensors' is the ONLY dimension mapped to 'Measure' in this submission.
      sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
      hygiene: { nistFunctions: ['Govern', 'Manage'], owaspIds: ['ASI03'] },
    };
    const failingChecks = [
      { id: 'context-1', dimension: 'context', passed: true },
      { id: 'skills-1', dimension: 'skills', passed: true },
      { id: 'sensors-1', dimension: 'sensors', passed: false },
      { id: 'hygiene-1', dimension: 'hygiene', passed: true },
    ];

    const failingResult = evaluateProfile({ checks: failingChecks, frameworkMapping }, nistOwaspBaselineV1);
    expect(failingResult.verdict).toBe('fail');

    const passingChecks = failingChecks.map((check) => (check.id === 'sensors-1' ? { ...check, passed: true } : check));
    const passingResult = evaluateProfile({ checks: passingChecks, frameworkMapping }, nistOwaspBaselineV1);
    expect(passingResult.verdict).toBe('pass');
  });

  test('submission with no checks[] (checks: null) throws a structured error, never silently passes/fails', () => {
    const evidence = { checks: null, frameworkMapping: {} };

    expect(() => evaluateProfile(evidence, nistOwaspBaselineV1)).toThrow(
      /no per-check evidence to evaluate/,
    );
  });

  test('submission with checks: undefined also throws (never silently passes/fails)', () => {
    const evidence = { checks: undefined, frameworkMapping: {} };

    expect(() => evaluateProfile(evidence, nistOwaspBaselineV1)).toThrow(
      /no per-check evidence to evaluate/,
    );
  });

  test('a check whose dimension has no key in frameworkMapping throws, naming the unmapped dimension, rather than silently dropping the check', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        // 'ghost-dimension' has no entry in frameworkMapping below -- a naive `?.` optional-chain
        // would silently drop this check from every function/id it should have contributed to,
        // potentially flipping a would-be fail into a pass.
        { id: 'ghost-1', dimension: 'ghost-dimension', passed: false },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
      },
    };

    expect(() => evaluateProfile(evidence, nistOwaspBaselineV1)).toThrow(/ghost-dimension/);
  });

  test('a frameworkMapping entry whose value is literally null (ordinary JSON.parse output, not an absent key) is treated as unmapped, not a native TypeError crash', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        // 'nullish-dimension' has a key in frameworkMapping below, but the value is `null` -- this is
        // completely ordinary output from `JSON.parse` of untrusted network JSON, and must not reach
        // `mapping.nistFunctions` (which would throw a native, unguarded TypeError) before the
        // Array.isArray check runs.
        { id: 'nullish-1', dimension: 'nullish-dimension', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        'nullish-dimension': null,
      },
    };

    let thrown: unknown;
    try {
      evaluateProfile(evidence as never, nistOwaspBaselineV1);
    } catch (e) {
      thrown = e;
    }

    expect(thrown).toBeInstanceOf(Error);
    expect((thrown as Error).message).toMatch(
      /dimension\(s\) with no frameworkMapping entry:.*nullish-dimension/,
    );
    expect((thrown as Error).message).not.toMatch(/Cannot read propert/);
  });

  test('a frameworkMapping entry missing nistFunctions/owaspIds arrays throws a structured error instead of crashing with a native TypeError', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'broken-1', dimension: 'broken', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        // 'broken' exists as a key but is missing both arrays -- malformed/incomplete shape.
        broken: {},
      },
    };

    expect(() => evaluateProfile(evidence as never, nistOwaspBaselineV1)).toThrow(/broken/);
  });

  test('two checks sharing the same id throw a structured error naming the duplicate, instead of producing an internally-inconsistent breakdown', () => {
    const evidence = {
      checks: [
        { id: 'dup-1', dimension: 'context', passed: true },
        // Same id as above, conflicting passed value.
        { id: 'dup-1', dimension: 'context', passed: false },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
      },
    };

    expect(() => evaluateProfile(evidence, nistOwaspBaselineV1)).toThrow(/dup-1/);
  });

  test('an OWASP id with zero checks mapped to it anywhere in the submission is not counted as at-risk', () => {
    const evidence = {
      // No 'hooks' or 'exit-gate' checks are present, so 'ASI10' (only reachable via 'exit-gate')
      // never appears in dimensionsInSubmission and must not show up in owaspIds/atRiskOwaspIds at
      // all -- there is nothing to be at-risk about.
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'skills-1', dimension: 'skills', passed: true },
        { id: 'sensors-1', dimension: 'sensors', passed: true },
        { id: 'ci-1', dimension: 'ci', passed: true },
        { id: 'hygiene-1', dimension: 'hygiene', passed: true },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        skills: { nistFunctions: ['Map', 'Manage'], owaspIds: ['ASI02', 'ASI05'] },
        sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
        ci: { nistFunctions: ['Measure', 'Manage'], owaspIds: ['ASI04', 'ASI08'] },
        hygiene: { nistFunctions: ['Govern', 'Manage'], owaspIds: ['ASI03'] },
        'exit-gate': { nistFunctions: ['Measure', 'Manage'], owaspIds: ['ASI01', 'ASI10'] },
      },
    };

    const result = evaluateProfile(evidence, nistOwaspBaselineV1);

    expect(result.verdict).toBe('pass');
    expect(result.breakdown.owaspIds['ASI10']).toBeUndefined();
    expect(result.breakdown.atRiskOwaspIds).toEqual([]);
    expect(Object.keys(result.breakdown.owaspIds).sort()).toEqual(
      ['ASI01', 'ASI02', 'ASI03', 'ASI04', 'ASI05', 'ASI06', 'ASI08'],
    );
  });

  test('purity: identical (evidence, profile) input always yields byte-identical output, and inputs are never mutated', () => {
    const evidence = {
      checks: [
        { id: 'context-1', dimension: 'context', passed: true },
        { id: 'sensors-1', dimension: 'sensors', passed: false },
      ],
      frameworkMapping: {
        context: { nistFunctions: ['Govern', 'Map'], owaspIds: ['ASI01', 'ASI06'] },
        sensors: { nistFunctions: ['Measure'], owaspIds: ['ASI08'] },
      },
    };
    const evidenceSnapshot = JSON.parse(JSON.stringify(evidence));
    const profileSnapshot = JSON.parse(JSON.stringify(nistOwaspBaselineV1));

    const resultA = evaluateProfile(evidence, nistOwaspBaselineV1);
    const resultB = evaluateProfile(evidence, nistOwaspBaselineV1);

    expect(JSON.stringify(resultA)).toBe(JSON.stringify(resultB));
    expect(evidence).toEqual(evidenceSnapshot);
    expect(nistOwaspBaselineV1).toEqual(profileSnapshot);
  });
});
