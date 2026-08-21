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
//
// IMPLEMENTATION NOTE (fixes a real signature collision -- see 2026-08-21 remediation): this
// deliberately never materializes a plain JS object as an intermediate "sorted" representation.
// An earlier version built `const sorted: Record<string, unknown> = {}` and assigned into it via
// `sorted[key] = value`. That is unsafe for two independent reasons:
//   1. When `key === '__proto__'`, bracket assignment on a plain object literal does NOT create an
//      own data property -- JS's special-cased `Object.prototype.__proto__` accessor intercepts
//      the write and replaces the object's internal prototype instead. The value is silently
//      dropped from the eventual `JSON.stringify` output, producing a genuine signature collision:
//      a breakdown containing a `"__proto__"` key canonicalized identically to the same breakdown
//      with that key removed.
//   2. V8/Node's object-property enumeration (which `JSON.stringify` follows) always places
//      integer-index-like string keys ("2", "9", "10") in ascending NUMERIC order regardless of
//      insertion order -- even though the accumulation loop iterated `Object.keys(obj).sort()` in
//      true lexicographic order, the assignment target's own enumeration order silently overrides
//      it once `JSON.stringify` is called on the accumulator.
// Building the canonical JSON text directly from sorted `[key, value]` entries -- via string
// concatenation, never `obj[key] = value` on a plain object -- sidesteps both: no plain-object
// property assignment ever happens, and the string is emitted in exactly the sorted iteration
// order rather than re-derived from a re-enumerated object.
function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function serializeCanonicalJsonValue(value: unknown): string | undefined {
  // Matches JSON.stringify's own omission behavior: `undefined`/functions/symbols are dropped
  // entirely from object properties, and become `null` inside arrays (handled by the array
  // branch below, which substitutes `'null'` when this returns `undefined`).
  if (value === undefined || typeof value === 'function' || typeof value === 'symbol') {
    return undefined;
  }
  if (value === null) {
    return 'null';
  }
  if (Array.isArray(value)) {
    const items = value.map((item) => serializeCanonicalJsonValue(item) ?? 'null');
    return '[' + items.join(',') + ']';
  }
  if (typeof value === 'object') {
    // Defensive guard (see Findings): a non-plain-object value (Date, RegExp, Map, class
    // instance, ...) reaching `Object.keys()` would silently collapse to `{}`, dropping its
    // content invisibly under a valid signature. `breakdown` is intentionally typed `unknown`
    // and, today, only ever arrives as already-JSON-parsed data (plain objects/arrays/
    // primitives) -- fail loud instead of silently losing data if that assumption is ever
    // violated.
    if (!isPlainObject(value)) {
      const ctorName = (value as { constructor?: { name?: string } }).constructor?.name ?? 'unknown';
      throw new Error(
        `serializeCanonicalJsonValue: cannot canonicalize non-plain-object value (constructor: ${ctorName}) -- ` +
          'breakdown must be JSON-plain data (object/array/string/number/boolean/null).',
      );
    }
    const obj = value as Record<string, unknown>;
    const fragments: string[] = [];
    for (const key of Object.keys(obj).sort()) {
      const serialized = serializeCanonicalJsonValue(obj[key]);
      if (serialized === undefined) continue;
      fragments.push(JSON.stringify(key) + ':' + serialized);
    }
    return '{' + fragments.join(',') + '}';
  }
  // Primitives (string, number, boolean): safe to hand directly to JSON.stringify.
  return JSON.stringify(value);
}

export function buildAccreditationCanonicalPayload(f: CanonicalAccreditationFields): string {
  // Fail loud instead of silently coalescing `undefined` to `'null'` (see 2026-08-21 remediation
  // cycle 3): `serializeCanonicalJsonValue(undefined)` returns `undefined` as its "omit this key"
  // signal for nested object properties (see the `if (serialized === undefined) continue;` branch
  // above). At the top level there is no key to omit -- `breakdown` is always emitted -- so an
  // `undefined` result here means the caller passed `breakdown: undefined`, which is a distinct
  // logical state from `breakdown: null` and must never canonicalize identically to it. Mirrors
  // this file's own Date-instance guard: fail loud with a clear error rather than a silent
  // fallback.
  const serializedBreakdown = serializeCanonicalJsonValue(f.breakdown);
  if (serializedBreakdown === undefined) {
    throw new Error(
      'buildAccreditationCanonicalPayload: breakdown must not be undefined -- ' +
        'pass null explicitly if there is no breakdown data (undefined and null must not canonicalize identically).',
    );
  }
  return (
    '{"submissionId":' +
    JSON.stringify(f.submissionId) +
    ',"profileId":' +
    JSON.stringify(f.profileId) +
    ',"profileVersion":' +
    JSON.stringify(f.profileVersion) +
    ',"verdict":' +
    JSON.stringify(f.verdict) +
    ',"breakdown":' +
    serializedBreakdown +
    ',"issuedAt":' +
    JSON.stringify(f.issuedAt) +
    '}'
  );
}
