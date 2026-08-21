// Server-reconstructed only, mirrors backend/src/signing/canonical-payload.ts's discipline exactly
// (Durable Decision 10 applied to the accreditation surface): the server never accepts a
// "canonical string" as request input. It always rebuilds this exact canonical JSON string itself
// from already-validated DTO fields before verifying a signature against it -- an accreditor
// cannot lie about what it "meant" to sign. Fixed key order so the same logical payload always
// produces a byte-identical canonical string.
//
// `submissionId`/`profileId`/`profileVersion`/`verdict`/`issuedAt` are all backend-controlled,
// known-shape primitives (see create-accreditation.dto.ts's `@IsUUID`/`@IsString`/`@IsIn`/
// `@IsISO8601` decorators) -- plain strings are never reordered by Postgres, so they need no
// special handling here.
export interface CanonicalAccreditationFields {
  submissionId: string;
  profileId: string;
  profileVersion: string;
  verdict: 'pass' | 'fail';
  breakdown: unknown;
  issuedAt: string;
}

// `breakdown` is deliberately schema-agnostic to this backend -- it is `jsonb`-typed `unknown`
// (Accreditation.breakdown) because the profile evaluator that produces its shape lives in the
// separate `accreditor/` package (Phase 3/4), not here. Postgres jsonb reorders object keys on
// storage/retrieval (by string length, then lexicographically). At write time this canonical
// string is built from the fresh in-memory DTO, so it's harmless there -- but once
// `accreditor verify-accreditation` fetches a persisted accreditation via `GET /accreditations/:id`
// and rebuilds this same canonical payload from that response to re-verify the signature, a plain
// pass-through of `breakdown` would let jsonb's reordering silently change the canonical string
// and produce a false "signature INVALID" report on a genuinely untampered accreditation. This
// recursive canonicalization neutralizes that: ALL object keys are sorted alphabetically at every
// nesting level (arrays keep their own element order -- only object keys are sorted), so whatever
// order Postgres hands keys back in becomes irrelevant to the resulting canonical string.
//
// MIRROR DISCIPLINE: when Phase 3/4 build the `accreditor/` package's own canonical-payload
// implementation (`accreditor/src/canonical-accreditation-payload.ts`), this exact transform must
// be reproduced byte-for-byte there too, or golden-string parity between the two independently
// maintained implementations will break (same "duplicate but golden-string-tested for parity"
// discipline already used between backend/ and the CLI's own canonical-payload.ts).
export function canonicalizeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map((item) => canonicalizeJsonValue(item));
  }
  if (value !== null && typeof value === 'object') {
    const obj = value as Record<string, unknown>;
    const sorted: Record<string, unknown> = {};
    for (const key of Object.keys(obj).sort()) {
      sorted[key] = canonicalizeJsonValue(obj[key]);
    }
    return sorted;
  }
  return value;
}

export function buildAccreditationCanonicalPayload(f: CanonicalAccreditationFields): string {
  return JSON.stringify({
    submissionId: f.submissionId,
    profileId: f.profileId,
    profileVersion: f.profileVersion,
    verdict: f.verdict,
    breakdown: canonicalizeJsonValue(f.breakdown),
    issuedAt: f.issuedAt,
  });
}
