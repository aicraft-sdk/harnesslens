import { describe, it, expect } from 'vitest';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from './canonical-accreditation-payload';

const baseFields: CanonicalAccreditationFields = {
  submissionId: '11111111-1111-4111-8111-111111111111',
  profileId: 'nist-owasp-baseline-v1',
  profileVersion: '1.0.0',
  verdict: 'pass',
  breakdown: { functions: { Govern: true, Map: true, Measure: true, Manage: true }, atRiskOwaspIds: [] },
  issuedAt: '2026-08-21T00:00:00.000Z',
};

describe('buildAccreditationCanonicalPayload -- fixed field order', () => {
  it('produces a byte-identical golden canonical string for a known input (breakdown keys recursively sorted)', () => {
    const result = buildAccreditationCanonicalPayload(baseFields);
    expect(result).toBe(
      '{"submissionId":"11111111-1111-4111-8111-111111111111","profileId":"nist-owasp-baseline-v1",' +
        '"profileVersion":"1.0.0","verdict":"pass",' +
        '"breakdown":{"atRiskOwaspIds":[],"functions":{"Govern":true,"Manage":true,"Map":true,"Measure":true}},' +
        '"issuedAt":"2026-08-21T00:00:00.000Z"}',
    );
  });

  it('tamper-evidence: altering a single field in breakdown after signing changes the canonical string', () => {
    const tampered = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { ...(baseFields.breakdown as object), functions: { Govern: false, Map: true, Measure: true, Manage: true } },
    });
    expect(tampered).not.toBe(buildAccreditationCanonicalPayload(baseFields));
  });

  it('a different verdict produces a different canonical string', () => {
    const failVerdict = buildAccreditationCanonicalPayload({ ...baseFields, verdict: 'fail' });
    expect(failVerdict).not.toBe(buildAccreditationCanonicalPayload(baseFields));
  });
});

describe('buildAccreditationCanonicalPayload -- recursive canonicalization of breakdown (jsonb key-reordering survival)', () => {
  // Postgres jsonb reorders object keys on storage/retrieval (by string length, then
  // lexicographically). `breakdown`'s shape is deliberately unknown/schema-agnostic to the
  // backend (the profile evaluator that produces it lives in the separate accreditor/ package),
  // so the fixed-key-order field-by-field rebuild technique used for checks[]/frameworkMapping
  // does not apply here. Instead, ALL object keys inside breakdown are recursively sorted
  // alphabetically at every nesting level (arrays keep their own order) so that whatever order
  // Postgres hands keys back in becomes irrelevant to the canonical string.
  it('sorts nested object keys alphabetically regardless of input insertion order', () => {
    const result = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { functions: { Map: true, Govern: true, Manage: true, Measure: true }, atRiskOwaspIds: [] },
    });
    expect(result).toBe(
      '{"submissionId":"11111111-1111-4111-8111-111111111111","profileId":"nist-owasp-baseline-v1",' +
        '"profileVersion":"1.0.0","verdict":"pass",' +
        '"breakdown":{"atRiskOwaspIds":[],"functions":{"Govern":true,"Manage":true,"Map":true,"Measure":true}}' +
        ',"issuedAt":"2026-08-21T00:00:00.000Z"}',
    );
  });

  it('produces the same canonical string regardless of input key order at any nesting level (order-independence)', () => {
    const orderA = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { functions: { Govern: true, Map: true, Measure: true, Manage: true }, atRiskOwaspIds: [] },
    });
    const orderB = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { atRiskOwaspIds: [], functions: { Manage: true, Measure: true, Map: true, Govern: true } },
    });
    expect(orderA).toBe(orderB);
  });

  it('preserves array element order while still sorting object keys inside array elements', () => {
    const result = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { atRiskOwaspIds: ['LLM03', 'LLM01'], notes: [{ z: 1, a: 2 }] },
    });
    expect(result).toContain('"breakdown":{"atRiskOwaspIds":["LLM03","LLM01"],"notes":[{"a":2,"z":1}]}');
  });
});
