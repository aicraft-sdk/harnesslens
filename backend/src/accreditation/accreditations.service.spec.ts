import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { describe, it, expect, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { AccreditationsService } from './accreditations.service';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from './canonical-accreditation-payload';
import type { CreateAccreditationDto } from './dto/create-accreditation.dto';
import type { Submission } from '../submissions/entities/submission.entity';
import type { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';
import type { Accreditation } from './entities/accreditation.entity';

const SUBMISSION_ID = '11111111-1111-4111-8111-111111111111';
const ACCREDITOR_ID = '22222222-2222-4222-8222-222222222222';
const OTHER_ACCREDITOR_ID = '33333333-3333-4333-8333-333333333333';
const KEY_ID = 'key-1';

function rawPublicKeyBase64(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function signFields(privateKey: KeyObject, fields: CanonicalAccreditationFields): string {
  const canonical = buildAccreditationCanonicalPayload(fields);
  return sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
}

const baseFields: CanonicalAccreditationFields = {
  submissionId: SUBMISSION_ID,
  profileId: 'nist-owasp-baseline-v1',
  profileVersion: '1.0.0',
  verdict: 'pass',
  breakdown: { functions: { Govern: true, Map: true, Measure: true, Manage: true }, atRiskOwaspIds: [] },
  issuedAt: '2026-08-21T00:00:00.000Z',
};

function buildDto(overrides: Partial<CreateAccreditationDto> = {}): CreateAccreditationDto {
  return {
    accreditorId: ACCREDITOR_ID,
    keyId: KEY_ID,
    profileId: baseFields.profileId,
    profileVersion: baseFields.profileVersion,
    verdict: baseFields.verdict,
    breakdown: baseFields.breakdown as Record<string, unknown>,
    issuedAt: baseFields.issuedAt,
    signature: '',
    ...overrides,
  };
}

function buildMocks(overrides: {
  submission?: Partial<Submission> | null;
  signingKey?: Partial<AccreditorSigningKey> | null;
} = {}) {
  const submission =
    overrides.submission === null
      ? null
      : { id: SUBMISSION_ID, checks: [{ id: 'CTX-01' }], ...overrides.submission };
  const signingKey =
    overrides.signingKey === null
      ? null
      : { keyId: KEY_ID, accreditorId: ACCREDITOR_ID, revokedAt: null, ...overrides.signingKey };

  const submissionsRepo = { findOneBy: vi.fn().mockResolvedValue(submission) } as unknown as Repository<Submission>;
  const accreditorSigningKeysRepo = {
    findOneBy: vi.fn().mockResolvedValue(signingKey),
  } as unknown as Repository<AccreditorSigningKey>;
  const accreditationsRepo = {
    insert: vi.fn().mockResolvedValue({ identifiers: [{ id: 'accreditation-1' }] }),
  } as unknown as Repository<Accreditation>;

  return { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo };
}

describe('AccreditationsService.create -- golden path', () => {
  it('accepts a signed accreditation whose signing key matches the claimed accreditorId, persists it', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = rawPublicKeyBase64(publicKey);
    const signature = signFields(privateKey, baseFields);
    const dto = buildDto({ signature });

    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({
      signingKey: { publicKey: publicKeyBase64 },
    });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: true, id: 'accreditation-1', verdict: 'pass' });
    expect(accreditationsRepo.insert).toHaveBeenCalledTimes(1);
    const insertedRow = (accreditationsRepo.insert as ReturnType<typeof vi.fn>).mock.calls[0][0];
    expect(insertedRow).toMatchObject({
      submissionId: SUBMISSION_ID,
      accreditorId: ACCREDITOR_ID,
      profileId: baseFields.profileId,
      profileVersion: baseFields.profileVersion,
      verdict: 'pass',
      breakdown: baseFields.breakdown,
      signature,
      keyId: KEY_ID,
    });
  });
});

describe('AccreditationsService.create -- Durable Decision 3 (accreditor-bound signature verification)', () => {
  it('rejects a signature built with a key belonging to a DIFFERENT accreditorId than claimed, does not persist', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = rawPublicKeyBase64(publicKey);
    // Key genuinely belongs to OTHER_ACCREDITOR_ID, but the request claims ACCREDITOR_ID.
    const signature = signFields(privateKey, baseFields);
    const dto = buildDto({ accreditorId: ACCREDITOR_ID, signature });

    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({
      signingKey: { accreditorId: OTHER_ACCREDITOR_ID, publicKey: publicKeyBase64 },
    });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'invalid signature' });
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });

  it('rejects a signature from a revoked accreditor signing key, does not persist', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = rawPublicKeyBase64(publicKey);
    const signature = signFields(privateKey, baseFields);
    const dto = buildDto({ signature });

    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({
      signingKey: { publicKey: publicKeyBase64, revokedAt: new Date('2026-01-01T00:00:00.000Z') },
    });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'invalid signature' });
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });

  it('rejects an unknown keyId, does not persist', async () => {
    const dto = buildDto({ signature: 'irrelevant' });
    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({ signingKey: null });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'invalid signature' });
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });
});

describe('AccreditationsService.create -- referenced-submission validity', () => {
  it('rejects when the referenced submission does not exist, never queries the signing key repo, does not persist', async () => {
    const dto = buildDto({ signature: 'irrelevant' });
    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({ submission: null });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'submission not found' });
    expect(accreditorSigningKeysRepo.findOneBy).not.toHaveBeenCalled();
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });

  it('rejects when the referenced submission has checks: null (no per-check evidence), never queries the signing key repo', async () => {
    const dto = buildDto({ signature: 'irrelevant' });
    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({
      submission: { checks: null },
    });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'submission has no per-check evidence to evaluate' });
    expect(accreditorSigningKeysRepo.findOneBy).not.toHaveBeenCalled();
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });
});

describe('AccreditationsService.create -- tamper-evidence on breakdown', () => {
  it('rejects when breakdown is altered after signing (canonical string changes, signature no longer verifies)', async () => {
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = rawPublicKeyBase64(publicKey);
    const signature = signFields(privateKey, baseFields);
    const tamperedBreakdown = {
      ...(baseFields.breakdown as object),
      functions: { Govern: false, Map: true, Measure: true, Manage: true },
    };
    const dto = buildDto({ signature, breakdown: tamperedBreakdown });

    const { submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo } = buildMocks({
      signingKey: { publicKey: publicKeyBase64 },
    });
    const service = new AccreditationsService(submissionsRepo, accreditorSigningKeysRepo, accreditationsRepo);

    const result = await service.create({ ...dto, submissionId: SUBMISSION_ID });

    expect(result).toEqual({ ok: false, reason: 'invalid signature' });
    expect(accreditationsRepo.insert).not.toHaveBeenCalled();
  });
});
