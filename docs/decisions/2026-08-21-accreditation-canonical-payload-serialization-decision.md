# Accreditation canonical-payload serialization (`buildAccreditationCanonicalPayload`, Phase 2)

## What Changed

Phase 2 (Task 2.1) of `docs/plans/2026-08-21-formal-certification-plan.md` added
`backend/src/accreditation/canonical-accreditation-payload.ts`, used by `AccreditationsService.create`
to server-reconstruct the exact string an accreditor signed before verifying its Ed25519 signature
(same "server never accepts a client-supplied canonical string" discipline as
`backend/src/signing/canonical-payload.ts`, Durable Decision 10). Unlike that existing file, the new
one's `breakdown` field is schema-agnostic `unknown` (jsonb) — the profile evaluator that produces
its shape lives in the separate `accreditor/` package (Phase 3/4), not in `backend/` — so it needed
a *recursive* canonicalizer rather than a fixed field-by-field rebuild.

Three same-day remediation commits (`8e3404e`, `cf5d95a`, `cf4fca7`) hardened this recursive
canonicalizer against three distinct signature-collision bugs found before it ever shipped:
1. **jsonb key reordering** (`8e3404e`) — Postgres reorders `jsonb` object keys on
   storage/retrieval; a naive pass-through of a re-fetched `breakdown` would silently change the
   canonical string on re-verification, producing a false "signature INVALID" report on a
   genuinely untampered accreditation. Fixed by sorting object keys alphabetically at every
   nesting level.
2. **`__proto__` collision + integer-key reordering** (`cf5d95a`) — the first sorted-key
   implementation accumulated into a plain object (`sorted[key] = value`) before `JSON.stringify`ing
   it. Bracket-assigning `key === '__proto__'` on a plain object literal doesn't create an own data
   property — it silently replaces the object's internal prototype instead, dropping that key from
   the output entirely and making a `breakdown` containing `"__proto__"` canonicalize identically to
   the same `breakdown` with that key removed. Separately, V8's own object-property enumeration
   always emits integer-index-like string keys ("2", "9", "10") in ascending numeric order
   regardless of insertion/sort order, silently overriding the intended lexicographic sort once
   `JSON.stringify` re-enumerated the accumulator. Fixed by building the canonical JSON text
   directly via string concatenation from sorted `[key, value]` entries — no plain-object property
   assignment ever happens.
3. **`undefined`/`null` collision** (`cf4fca7`) — the serializer's "omit this key" signal
   (`serializeCanonicalJsonValue` returning `undefined`) was being silently coalesced to `'null'` at
   the top level for `breakdown` itself, making `breakdown: undefined` canonicalize identically to
   `breakdown: null` — two distinct logical states. Fixed to fail loud (throw) instead.

## Why

An accreditation record's entire value proposition rests on the same guarantee the evidence package
already established for submissions: a third party (`accreditor verify-accreditation`) must be able
to independently re-verify a persisted record's signature by re-fetching it and rebuilding the exact
canonical string that was signed — without trusting the backend's own claim. Because `breakdown` is
schema-agnostic (owned by a separate package, not `backend/`), the canonicalizer can't rely on a
fixed field list like the submission payload's; it has to walk arbitrary JSON safely. Each of the
three bugs above is a way an untampered, honestly-signed `breakdown` could re-canonicalize to a
*different* string after a round trip through Postgres jsonb and `JSON.parse`, turning either into a
false negative (rejecting a legitimate record) or, worse for `__proto__`, a genuine signature
collision where two different logical payloads produce the same canonical string and thus the same
valid signature.

## Alternatives Considered

- **Reuse `backend/src/signing/canonical-payload.ts`'s field-by-field object-accumulator pattern
  directly:** rejected — that file only ever serializes a small, backend-known, fixed field set
  (`repoId`, `score`, `dimensions`, ...); it was never exercised against arbitrary nested
  attacker/accreditor-controlled key names, so its `payload[key] = value`-style construction never
  surfaced the `__proto__`/integer-key-ordering hazards that a schema-agnostic `breakdown` does.
- **Materialize a sorted plain-object copy, then `JSON.stringify` it (the first fix attempt,
  `8e3404e`):** rejected after `cf5d95a` — provably unsafe for both `__proto__` keys (silently
  dropped via the prototype-accessor special case) and integer-like string keys (V8's own
  enumeration order overrides insertion/sort order once re-`JSON.stringify`d). Superseded by
  building the canonical string directly via concatenation from sorted entries, bypassing plain-object
  property assignment entirely.
- **Use a `Map` instead of a plain object as the accumulator:** not implemented — direct string
  concatenation from sorted `[key, value]` pairs solves the same problem with no intermediate
  data structure at all, and was already in hand once the object-accumulator approach was ruled out.
- **Coalesce `breakdown: undefined` to `null` silently:** rejected in `cf4fca7` — collapses two
  distinct logical states (accreditor didn't set `breakdown` vs. accreditor explicitly signed
  `null`) into one canonical string, which is the same class of signature-collision risk as the
  `__proto__` bug, just via a different code path.

## Impact

- **Who is affected:** `AccreditationsService.create` (server-side verification of every incoming
  `POST /submissions/:id/accreditations`), and — per the file's own "MIRROR DISCIPLINE" comment —
  `accreditor/src/canonical-accreditation-payload.ts`'s client-side implementation, which
  reproduces this exact recursive, sorted-key, direct-string-serialization transform byte-for-byte
  (implemented in Phase 4's Task 4.2, carrying forward this same remediation note verbatim in its
  own header comment) so golden-string parity between the two independently maintained
  implementations holds — consumed by `accreditor verify-accreditation` to independently re-verify
  a fetched `GET /accreditations/:id` record's signature.
- **Migration:** none — `accreditations` is a new table/endpoint with no pre-existing signers to
  reconcile; all three fixes landed before this surface was ever exposed.
- **Ongoing maintenance:** any future canonical-payload implementation in this codebase that must
  serialize schema-agnostic (not backend-owned-fixed-shape) JSON data for signing/verification
  should default to this recursive, sort-keys-then-concatenate-a-string discipline rather than
  the simpler field-by-field object-accumulator pattern `canonical-payload.ts` uses — the latter is
  only safe when every field name is backend-controlled and known in advance.
