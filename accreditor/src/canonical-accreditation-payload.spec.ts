import { describe, it, expect } from 'vitest';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from './canonical-accreditation-payload.js';

// Golden strings shared verbatim with backend/src/accreditation/canonical-accreditation-payload.spec.ts
// -- cross-package parity discipline (Durable Decision 4, Provable Property 2). If these two spec
// files ever diverge in expected output for the same input, the two independently-maintained
// implementations have drifted and `accreditor verify-accreditation` will report false negatives
// against genuinely valid backend-issued signatures.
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

describe('buildAccreditationCanonicalPayload -- __proto__ key handling (prototype-pollution-adjacent collision)', () => {
  it('preserves a literal "__proto__" key\'s content in the canonical string without silent data loss', () => {
    const breakdown = JSON.parse('{"__proto__":{"leaked":true},"safe":"value"}') as unknown;
    const result = buildAccreditationCanonicalPayload({ ...baseFields, breakdown });
    expect(result).toContain('"__proto__":{"leaked":true}');
    expect(result).toContain('"safe":"value"');
  });

  it('produces a DIFFERENT canonical string for breakdowns that differ only by presence of a "__proto__" key (collision closed)', () => {
    const withProtoKey = JSON.parse('{"__proto__":{"leaked":true},"safe":"value"}') as unknown;
    const withoutProtoKey = { safe: 'value' };
    const resultWith = buildAccreditationCanonicalPayload({ ...baseFields, breakdown: withProtoKey });
    const resultWithout = buildAccreditationCanonicalPayload({ ...baseFields, breakdown: withoutProtoKey });
    expect(resultWith).not.toBe(resultWithout);
  });
});

describe('buildAccreditationCanonicalPayload -- true alphabetical key order (not V8 integer-key reordering)', () => {
  it('canonicalizes integer-like string keys in true lexicographic order, not V8 numeric-ascending order', () => {
    const result = buildAccreditationCanonicalPayload({
      ...baseFields,
      breakdown: { '2': 'a', '10': 'b', '9': 'c' },
    });
    expect(result).toContain('"breakdown":{"10":"b","2":"a","9":"c"}');
  });
});

describe('buildAccreditationCanonicalPayload -- non-plain-object values in breakdown', () => {
  it('throws a clear error instead of silently collapsing a Date instance to {}', () => {
    expect(() => buildAccreditationCanonicalPayload({ ...baseFields, breakdown: { issuedOn: new Date('2026-08-21T00:00:00.000Z') } })).toThrow(
      /non-plain-object/i,
    );
  });
});

describe('buildAccreditationCanonicalPayload -- breakdown: null vs breakdown: undefined (collision closed)', () => {
  it('serializes breakdown: null normally to "breakdown":null', () => {
    const result = buildAccreditationCanonicalPayload({ ...baseFields, breakdown: null });
    expect(result).toContain('"breakdown":null');
  });

  it('throws a clear error for breakdown: undefined instead of silently coalescing to null (collision closed)', () => {
    const fieldsWithUndefinedBreakdown = { ...baseFields, breakdown: undefined } as any;
    expect(() => buildAccreditationCanonicalPayload(fieldsWithUndefinedBreakdown)).toThrow(/breakdown/i);
  });

  it('breakdown: null and breakdown: undefined produce genuinely different outcomes (no collision)', () => {
    const nullResult = buildAccreditationCanonicalPayload({ ...baseFields, breakdown: null });
    const undefinedFields = { ...baseFields, breakdown: undefined } as any;
    expect(nullResult).toContain('"breakdown":null');
    expect(() => buildAccreditationCanonicalPayload(undefinedFields)).toThrow();
  });
});
