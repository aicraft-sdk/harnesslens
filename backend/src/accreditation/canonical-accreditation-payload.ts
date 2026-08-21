// Server-reconstructed only, mirrors backend/src/signing/canonical-payload.ts's discipline exactly
// (Durable Decision 10 applied to the accreditation surface): the server never accepts a
// "canonical string" as request input. It always rebuilds this exact canonical JSON string itself
// from already-validated DTO fields before verifying a signature against it -- an accreditor
// cannot lie about what it "meant" to sign. Fixed key order so the same logical payload always
// produces a byte-identical canonical string.
export interface CanonicalAccreditationFields {
  submissionId: string;
  profileId: string;
  profileVersion: string;
  verdict: 'pass' | 'fail';
  breakdown: unknown;
  issuedAt: string;
}

export function buildAccreditationCanonicalPayload(f: CanonicalAccreditationFields): string {
  return JSON.stringify({
    submissionId: f.submissionId,
    profileId: f.profileId,
    profileVersion: f.profileVersion,
    verdict: f.verdict,
    breakdown: f.breakdown,
    issuedAt: f.issuedAt,
  });
}
