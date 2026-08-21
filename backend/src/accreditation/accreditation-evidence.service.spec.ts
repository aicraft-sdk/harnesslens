import { describe, it, expect, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { AccreditationEvidenceService } from './accreditation-evidence.service';
import type { Accreditation } from './entities/accreditation.entity';
import type { Submission } from '../submissions/entities/submission.entity';

const ACCREDITATION_ID = '11111111-1111-4111-8111-111111111111';
const SUBMISSION_ID = '22222222-2222-4222-8222-222222222222';
const OWNER_ACCOUNT_ID = 'owner-account';
const OTHER_ACCOUNT_ID = 'other-account';

function buildAccreditationRow(overrides: Partial<Accreditation> = {}): Accreditation {
  return {
    id: ACCREDITATION_ID,
    submissionId: SUBMISSION_ID,
    accreditorId: 'accreditor-1',
    profileId: 'nist-owasp-baseline-v1',
    profileVersion: '1.0.0',
    verdict: 'pass',
    breakdown: { functions: {} },
    issuedAt: new Date('2026-08-21T00:00:00.000Z'),
    signature: 'sig',
    keyId: 'key-1',
    createdAt: new Date('2026-08-21T00:00:01.000Z'),
    ...overrides,
  } as Accreditation;
}

function buildPublicSubmission(): Partial<Submission> {
  return { id: SUBMISSION_ID, repo: { visibility: 'public', accountId: OWNER_ACCOUNT_ID } as never };
}

function buildPrivateSubmission(): Partial<Submission> {
  return { id: SUBMISSION_ID, repo: { visibility: 'private', accountId: OWNER_ACCOUNT_ID } as never };
}

function buildMocks(accreditation: Accreditation | null, submission: Partial<Submission> | null) {
  const accreditationsRepo = {
    findOneBy: vi.fn().mockResolvedValue(accreditation),
    find: vi.fn().mockResolvedValue(accreditation ? [accreditation] : []),
  } as unknown as Repository<Accreditation>;
  const submissionsRepo = {
    findOne: vi.fn().mockResolvedValue(submission),
  } as unknown as Repository<Submission>;
  return { accreditationsRepo, submissionsRepo };
}

describe('AccreditationEvidenceService.getAccreditation', () => {
  it('returns null (never queries the repository) for a malformed, non-UUID id', async () => {
    const { accreditationsRepo, submissionsRepo } = buildMocks(null, null);
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.getAccreditation('not-a-uuid', undefined);

    expect(result).toBeNull();
    expect(accreditationsRepo.findOneBy).not.toHaveBeenCalled();
  });

  it('returns null for an unknown id', async () => {
    const { accreditationsRepo, submissionsRepo } = buildMocks(null, null);
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.getAccreditation(ACCREDITATION_ID, undefined);

    expect(result).toBeNull();
  });

  it('returns the full whitelisted record for a public repo accreditation', async () => {
    const row = buildAccreditationRow();
    const { accreditationsRepo, submissionsRepo } = buildMocks(row, buildPublicSubmission());
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.getAccreditation(ACCREDITATION_ID, undefined);

    expect(result).toEqual({
      id: ACCREDITATION_ID,
      submissionId: SUBMISSION_ID,
      accreditorId: 'accreditor-1',
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown: { functions: {} },
      issuedAt: '2026-08-21T00:00:00.000Z',
      signature: 'sig',
      keyId: 'key-1',
    });
  });

  it('returns null for a private repo accreditation when requestingAccountId does not own it', async () => {
    const row = buildAccreditationRow();
    const { accreditationsRepo, submissionsRepo } = buildMocks(row, buildPrivateSubmission());
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.getAccreditation(ACCREDITATION_ID, OTHER_ACCOUNT_ID);

    expect(result).toBeNull();
  });

  it('returns the full record for a private repo accreditation when requestingAccountId owns it', async () => {
    const row = buildAccreditationRow();
    const { accreditationsRepo, submissionsRepo } = buildMocks(row, buildPrivateSubmission());
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.getAccreditation(ACCREDITATION_ID, OWNER_ACCOUNT_ID);

    expect(result?.id).toBe(ACCREDITATION_ID);
  });
});

describe('AccreditationEvidenceService.listForSubmission', () => {
  it('returns null (never queries the submissions repository) for a malformed, non-UUID submissionId', async () => {
    const { accreditationsRepo, submissionsRepo } = buildMocks(null, null);
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.listForSubmission('not-a-uuid', undefined);

    expect(result).toBeNull();
    expect(submissionsRepo.findOne).not.toHaveBeenCalled();
  });

  it('returns null for an unknown submissionId', async () => {
    const { accreditationsRepo, submissionsRepo } = buildMocks(null, null);
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.listForSubmission(SUBMISSION_ID, undefined);

    expect(result).toBeNull();
  });

  it('returns null for a private repo submission when requestingAccountId does not own it', async () => {
    const { accreditationsRepo, submissionsRepo } = buildMocks(null, buildPrivateSubmission());
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.listForSubmission(SUBMISSION_ID, OTHER_ACCOUNT_ID);

    expect(result).toBeNull();
  });

  it('returns an empty array (never null) for a visible submission with no accreditation records yet', async () => {
    const accreditationsRepo = {
      findOneBy: vi.fn(),
      find: vi.fn().mockResolvedValue([]),
    } as unknown as Repository<Accreditation>;
    const submissionsRepo = {
      findOne: vi.fn().mockResolvedValue(buildPublicSubmission()),
    } as unknown as Repository<Submission>;
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.listForSubmission(SUBMISSION_ID, undefined);

    expect(result).toEqual([]);
  });

  it('returns every whitelisted record for a visible submission with multiple accreditations', async () => {
    const rowA = buildAccreditationRow({ id: '33333333-3333-4333-8333-333333333333', accreditorId: 'accreditor-a' });
    const rowB = buildAccreditationRow({ id: '44444444-4444-4444-8444-444444444444', accreditorId: 'accreditor-b' });
    const accreditationsRepo = {
      findOneBy: vi.fn(),
      find: vi.fn().mockResolvedValue([rowA, rowB]),
    } as unknown as Repository<Accreditation>;
    const submissionsRepo = {
      findOne: vi.fn().mockResolvedValue(buildPublicSubmission()),
    } as unknown as Repository<Submission>;
    const service = new AccreditationEvidenceService(accreditationsRepo, submissionsRepo);

    const result = await service.listForSubmission(SUBMISSION_ID, undefined);

    expect(result?.map((r) => r.id)).toEqual([rowA.id, rowB.id]);
  });
});
