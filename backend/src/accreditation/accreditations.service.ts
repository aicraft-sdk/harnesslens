import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Submission } from '../submissions/entities/submission.entity';
import { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';
import { Accreditation } from './entities/accreditation.entity';
import { buildAccreditationCanonicalPayload } from './canonical-accreditation-payload';
import { verifyEd25519 } from '../signing/ed25519';
import type { CreateAccreditationDto } from './dto/create-accreditation.dto';

export interface CreateAccreditationInput extends CreateAccreditationDto {
  // Resolved from the trusted `:id` route param by the controller, never from client body input.
  submissionId: string;
}

export type CreateAccreditationResult =
  | { ok: true; id: string; verdict: 'pass' | 'fail' }
  | { ok: false; reason: string };

const SUBMISSION_NOT_FOUND_REASON = 'submission not found';
const NO_EVIDENCE_REASON = 'submission has no per-check evidence to evaluate';
const INVALID_SIGNATURE_REASON = 'invalid signature';

@Injectable()
export class AccreditationsService {
  constructor(
    @InjectRepository(Submission) private readonly submissionsRepo: Repository<Submission>,
    @InjectRepository(AccreditorSigningKey)
    private readonly accreditorSigningKeysRepo: Repository<AccreditorSigningKey>,
    @InjectRepository(Accreditation) private readonly accreditationsRepo: Repository<Accreditation>,
  ) {}

  /**
   * Rejects (never partially accepts) when: the referenced submission doesn't exist; the
   * referenced submission has `checks: null` (Durable Decision 7 -- nothing to evaluate); the
   * accreditor signing key doesn't exist, is revoked, or its `accreditorId` doesn't match the
   * claimed `accreditorId` (Durable Decision 3 -- the exact property whose absence caused the
   * 2026-08-14 CRITICAL bug); or the reconstructed canonical payload's signature doesn't verify.
   * The signing-key-related rejections (unknown key / wrong accreditor / revoked / bad signature)
   * all share the same generic INVALID_SIGNATURE_REASON, mirroring
   * SubmissionsService.verifySignedSubmission's fail-closed discipline -- a caller can never use
   * response content as an oracle to distinguish "no such key" from "wrong accreditor" from "bad
   * signature". Never performs a provisioning write: an unknown accreditorId/keyId is rejected,
   * not auto-registered.
   */
  async create(dto: CreateAccreditationInput): Promise<CreateAccreditationResult> {
    const submission = await this.submissionsRepo.findOneBy({ id: dto.submissionId });
    if (!submission) {
      return { ok: false, reason: SUBMISSION_NOT_FOUND_REASON };
    }
    if (submission.checks === null) {
      return { ok: false, reason: NO_EVIDENCE_REASON };
    }

    const signingKey = await this.accreditorSigningKeysRepo.findOneBy({ keyId: dto.keyId });
    if (!signingKey || signingKey.revokedAt !== null || signingKey.accreditorId !== dto.accreditorId) {
      return { ok: false, reason: INVALID_SIGNATURE_REASON };
    }

    // Server-reconstructed only (Durable Decision 10, mirrored) -- never accepts a client-supplied
    // canonical string.
    const canonicalPayload = buildAccreditationCanonicalPayload({
      submissionId: dto.submissionId,
      profileId: dto.profileId,
      profileVersion: dto.profileVersion,
      verdict: dto.verdict,
      breakdown: dto.breakdown,
      issuedAt: dto.issuedAt,
    });

    let verified: boolean;
    try {
      verified = verifyEd25519(signingKey.publicKey, canonicalPayload, dto.signature);
    } catch {
      // Any verification failure (malformed key/signature bytes, etc.) fails closed.
      verified = false;
    }
    if (!verified) {
      return { ok: false, reason: INVALID_SIGNATURE_REASON };
    }

    const insertResult = await this.accreditationsRepo.insert({
      submissionId: dto.submissionId,
      accreditorId: dto.accreditorId,
      profileId: dto.profileId,
      profileVersion: dto.profileVersion,
      verdict: dto.verdict,
      breakdown: dto.breakdown,
      issuedAt: new Date(dto.issuedAt),
      signature: dto.signature,
      keyId: dto.keyId,
    });
    const id = insertResult.identifiers[0]?.id as string;
    return { ok: true, id, verdict: dto.verdict };
  }
}
