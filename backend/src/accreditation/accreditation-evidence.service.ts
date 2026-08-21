import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { isUUID } from 'class-validator';
import type { Repository } from 'typeorm';
import { Accreditation } from './entities/accreditation.entity';
import { Submission } from '../submissions/entities/submission.entity';
import { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';

export interface AccreditationEvidence {
  id: string;
  submissionId: string;
  accreditorId: string;
  profileId: string;
  profileVersion: string;
  verdict: 'pass' | 'fail';
  breakdown: unknown;
  issuedAt: string;
  signature: string;
  keyId: string;
  publicKey: string | null;
}

@Injectable()
export class AccreditationEvidenceService {
  constructor(
    @InjectRepository(Accreditation) private readonly accreditationsRepo: Repository<Accreditation>,
    @InjectRepository(Submission) private readonly submissionsRepo: Repository<Submission>,
    @InjectRepository(AccreditorSigningKey)
    private readonly accreditorSigningKeysRepo: Repository<AccreditorSigningKey>,
  ) {}

  /**
   * Denormalizes the signing key's `publicKey` onto the returned record so `accreditor
   * verify-accreditation` can verify the signature from this single response, without a second
   * endpoint round trip (Task 4.2's behavior contract). Mirrors SubmissionEvidenceService's
   * identical `keyId` -> `publicKey` lookup exactly, including Durable Decision 8: revocation is
   * not retroactive here -- this never checks `revokedAt`, so an already-issued accreditation's
   * originally-stored signature/payload/publicKey survives a later key revocation unchanged.
   */
  private async resolvePublicKey(keyId: string): Promise<string | null> {
    const key = await this.accreditorSigningKeysRepo.findOneBy({ keyId });
    return key?.publicKey ?? null;
  }

  // Explicit field whitelist -- never `{ ...accreditation }` (never leak an internal relation
  // object or any future entity field by accident).
  private async toEvidence(accreditation: Accreditation): Promise<AccreditationEvidence> {
    const publicKey = await this.resolvePublicKey(accreditation.keyId);
    return {
      id: accreditation.id,
      submissionId: accreditation.submissionId,
      accreditorId: accreditation.accreditorId,
      profileId: accreditation.profileId,
      profileVersion: accreditation.profileVersion,
      verdict: accreditation.verdict,
      breakdown: accreditation.breakdown,
      issuedAt: accreditation.issuedAt.toISOString(),
      signature: accreditation.signature,
      keyId: accreditation.keyId,
      publicKey,
    };
  }

  /**
   * Returns null for: unknown id, malformed (non-UUID) id (never 500s, mirrors
   * SubmissionEvidenceService), and a private repo's accreditation when requestingAccountId
   * doesn't own the referenced submission's repo -- all three are intentionally indistinguishable
   * to the caller (404 either way at the controller).
   */
  async getAccreditation(id: string, requestingAccountId: string | undefined): Promise<AccreditationEvidence | null> {
    if (!isUUID(id)) {
      return null;
    }

    const accreditation = await this.accreditationsRepo.findOneBy({ id });
    if (!accreditation) {
      return null;
    }

    const submission = await this.submissionsRepo.findOne({
      where: { id: accreditation.submissionId },
      relations: ['repo'],
    });
    if (!submission?.repo) {
      return null;
    }
    if (submission.repo.visibility === 'private' && submission.repo.accountId !== requestingAccountId) {
      return null;
    }

    return this.toEvidence(accreditation);
  }

  /**
   * Returns null for: an unknown/malformed submissionId, or a private repo's submission when
   * requestingAccountId doesn't own it -- same indistinguishability discipline as getAccreditation
   * above. Returns an empty array (never null) when the submission is visible but has no
   * accreditation records yet (Durable Decision 6 -- append-only, no record is guaranteed to
   * exist).
   */
  async listForSubmission(
    submissionId: string,
    requestingAccountId: string | undefined,
  ): Promise<AccreditationEvidence[] | null> {
    if (!isUUID(submissionId)) {
      return null;
    }

    const submission = await this.submissionsRepo.findOne({ where: { id: submissionId }, relations: ['repo'] });
    if (!submission?.repo) {
      return null;
    }
    if (submission.repo.visibility === 'private' && submission.repo.accountId !== requestingAccountId) {
      return null;
    }

    const rows = await this.accreditationsRepo.find({ where: { submissionId } });
    return Promise.all(rows.map((row) => this.toEvidence(row)));
  }
}
