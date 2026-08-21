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
  it('produces a byte-identical golden canonical string for a known input', () => {
    const result = buildAccreditationCanonicalPayload(baseFields);
    expect(result).toBe(
      '{"submissionId":"11111111-1111-4111-8111-111111111111","profileId":"nist-owasp-baseline-v1",' +
        '"profileVersion":"1.0.0","verdict":"pass",' +
        '"breakdown":{"functions":{"Govern":true,"Map":true,"Measure":true,"Manage":true},"atRiskOwaspIds":[]},' +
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
