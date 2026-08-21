import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, type Repository } from 'typeorm';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { AppModule } from '../../src/app.module';
import { Account } from '../../src/accounts/entities/account.entity';
import { SigningKey } from '../../src/signing-keys/entities/signing-key.entity';
import { Repo } from '../../src/repos/entities/repo.entity';
import { Submission } from '../../src/submissions/entities/submission.entity';
import { RejectedSubmission } from '../../src/submissions/entities/rejected-submission.entity';
import { Accreditor } from '../../src/accreditation/entities/accreditor.entity';
import { AccreditorSigningKey } from '../../src/accreditation/entities/accreditor-signing-key.entity';
import { Accreditation } from '../../src/accreditation/entities/accreditation.entity';
import { InitSchema1786633235167 } from '../../src/migrations/1786633235167-InitSchema';
import { AddChecksToSubmissions1787126020558 } from '../../src/migrations/1787126020558-AddChecksToSubmissions';
import { AddAccreditorTables1787314113745 } from '../../src/migrations/1787314113745-AddAccreditorTables';
import { AddAccreditations1787316949833 } from '../../src/migrations/1787316949833-AddAccreditations';
import { createGlobalValidationPipe } from '../../src/common/validation-pipe.factory';
import { buildAccreditationCanonicalPayload, type CanonicalAccreditationFields } from '../../src/accreditation/canonical-accreditation-payload';
import { verifyEd25519 } from '../../src/signing/ed25519';

const breakdown = { functions: { Govern: true, Map: true, Measure: true, Manage: true }, atRiskOwaspIds: [] };

function rawPublicKeyBase64(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function signAccreditation(privateKey: KeyObject, fields: CanonicalAccreditationFields): string {
  const canonical = buildAccreditationCanonicalPayload(fields);
  return sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
}

// `submissionId` is deliberately excluded from the POST body -- it comes from the trusted `:id`
// route param, not client body input (see create-accreditation.dto.ts), so with
// forbidNonWhitelisted: true a body that includes it would be rejected outright.
function accreditationBody(
  fields: CanonicalAccreditationFields,
  extra: { accreditorId: string; keyId: string; signature: string },
) {
  const { submissionId: _submissionId, ...rest } = fields;
  return { accreditorId: extra.accreditorId, keyId: extra.keyId, ...rest, signature: extra.signature };
}

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  const migrationDs = new DataSource({
    type: 'postgres',
    url: container.getConnectionUri(),
    entities: [Account, SigningKey, Repo, Submission, RejectedSubmission, Accreditor, AccreditorSigningKey, Accreditation],
    migrations: [
      InitSchema1786633235167,
      AddChecksToSubmissions1787126020558,
      AddAccreditorTables1787314113745,
      AddAccreditations1787316949833,
    ],
  });
  await migrationDs.initialize();
  await migrationDs.runMigrations();
  await migrationDs.destroy();
}, 60_000);

afterAll(async () => {
  await container.stop();
});

describe('POST /submissions/:id/accreditations, GET /accreditations/:id, GET /submissions/:id/accreditations', () => {
  let app: import('@nestjs/common').INestApplication;
  let dataSource: DataSource;
  let reposRepo: Repository<Repo>;
  let submissionsRepo: Repository<Submission>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    dataSource = moduleRef.get(DataSource);
    reposRepo = dataSource.getRepository(Repo);
    submissionsRepo = dataSource.getRepository(Submission);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query(
      'TRUNCATE TABLE accounts, repos, signing_keys, submissions, rejected_submissions, accreditors, accreditor_signing_keys, accreditations RESTART IDENTITY CASCADE',
    );
  });

  async function registerAccountAndSubmitEvidence(orgName: string, opts: { checks?: unknown } = {}) {
    const accountRes = await request(app.getHttpServer()).post('/accounts').send({ orgName }).expect(201);
    const account = accountRes.body as { accountId: string; apiKey: string };

    if ('checks' in opts) {
      // Directly insert an evidence-less submission (checks: null) -- bypasses the signed
      // POST /submissions flow, which always attaches checks when provided.
      const repo = await reposRepo.save(
        reposRepo.create({ repoId: `${orgName}/widgets`, accountId: account.accountId, visibility: 'public' }),
      );
      const insertResult = await submissionsRepo.insert({
        repoId: repo.id,
        score: '50',
        level: { index: 1, name: 'L1' },
        dimensions: [],
        checks: null,
        frameworkMapping: {},
        commitSha: 'a'.repeat(40),
        scannedAt: new Date(),
        verified: false,
      });
      return { account, submissionId: insertResult.identifiers[0]?.id as string };
    }

    const submissionRes = await request(app.getHttpServer())
      .post('/submissions')
      .send({
        repoId: `${orgName}/widgets`,
        score: 90,
        level: { index: 4, name: 'L4' },
        dimensions: [{ id: 'ci', title: 'CI Coverage', earned: 10, max: 10, percent: 100 }],
        checks: [
          { id: 'CTX-01', dimension: 'context', title: 'Has AGENTS.md', points: 5, earned: 5, passed: true, evidence: 'found' },
        ],
        frameworkMapping: { ci: { nistFunctions: ['Govern', 'Map', 'Measure', 'Manage'], owaspIds: [] } },
        commitSha: 'a'.repeat(40),
        scannedAt: '2026-08-21T00:00:00.000Z',
      })
      .expect(201);

    return { account, submissionId: submissionRes.body.id as string };
  }

  async function registerAccreditorAndKey(name: string) {
    const accreditorRes = await request(app.getHttpServer()).post('/accreditors').send({ name }).expect(201);
    const accreditor = accreditorRes.body as { accreditorId: string; apiKey: string };
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const publicKeyBase64 = rawPublicKeyBase64(publicKey);
    const keyRes = await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: publicKeyBase64 })
      .expect(201);
    return { accreditor, privateKey, publicKeyBase64, keyId: keyRes.body.keyId as string };
  }

  it('golden path: a signed accreditation is accepted, persisted, and independently re-verifiable via GET /accreditations/:id', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme');
    const { accreditor, privateKey, keyId } = await registerAccreditorAndKey('nist-labs');

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    const createRes = await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(201);

    expect(createRes.body).toEqual({ id: expect.any(String), verdict: 'pass' });

    const getRes = await request(app.getHttpServer()).get(`/accreditations/${createRes.body.id}`).expect(200);
    expect(getRes.body).toMatchObject({
      id: createRes.body.id,
      submissionId,
      accreditorId: accreditor.accreditorId,
      profileId: fields.profileId,
      profileVersion: fields.profileVersion,
      verdict: 'pass',
      breakdown,
      issuedAt: fields.issuedAt,
      signature,
      keyId,
    });
    expect(Object.keys(getRes.body).sort()).toEqual(
      [
        'id',
        'submissionId',
        'accreditorId',
        'profileId',
        'profileVersion',
        'verdict',
        'breakdown',
        'issuedAt',
        'signature',
        'keyId',
        'publicKey',
      ].sort(),
    );

    const listRes = await request(app.getHttpServer()).get(`/submissions/${submissionId}/accreditations`).expect(200);
    expect(listRes.body).toHaveLength(1);
    expect(listRes.body[0].id).toBe(createRes.body.id);
  });

  it('rejects a signature built with a key belonging to a DIFFERENT accreditorId than claimed -- 400, no row persisted', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme');
    const { privateKey, keyId } = await registerAccreditorAndKey('nist-labs');
    const { accreditor: otherAccreditor } = await registerAccreditorAndKey('other-accreditor');

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: otherAccreditor.accreditorId, keyId, signature }))
      .expect(400);

    const accreditationsRepo = dataSource.getRepository(Accreditation);
    expect(await accreditationsRepo.count()).toBe(0);
  });

  it('rejects a revoked accreditor signing key -- 400, no row persisted', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme');
    const { accreditor, privateKey, keyId } = await registerAccreditorAndKey('nist-labs');

    await request(app.getHttpServer())
      .delete(`/accreditors/${accreditor.accreditorId}/signing-keys/${keyId}`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .expect(204);

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(400);

    const accreditationsRepo = dataSource.getRepository(Accreditation);
    expect(await accreditationsRepo.count()).toBe(0);
  });

  it('rejects a reference to an unknown submissionId -- 400', async () => {
    const { accreditor, privateKey, keyId } = await registerAccreditorAndKey('nist-labs');
    const unknownSubmissionId = '11111111-1111-4111-8111-111111111111';

    const fields: CanonicalAccreditationFields = {
      submissionId: unknownSubmissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    await request(app.getHttpServer())
      .post(`/submissions/${unknownSubmissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(400);
  });

  it('rejects an evidence-less submission (checks: null) -- 400', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme', { checks: null });
    const { accreditor, privateKey, keyId } = await registerAccreditorAndKey('nist-labs');

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'fail',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(400);
  });

  it('GET /accreditations/:id returns 404 for an unknown id', async () => {
    await request(app.getHttpServer())
      .get('/accreditations/11111111-1111-4111-8111-111111111111')
      .expect(404);
  });

  it('GET /accreditations/:id returns 404 (never 500) for a malformed, non-UUID id', async () => {
    await request(app.getHttpServer()).get('/accreditations/not-a-uuid').expect(404);
  });

  it('private-repo visibility parity: unauthenticated 404, non-owner 404, owner 200', async () => {
    const owner = await request(app.getHttpServer()).post('/accounts').send({ orgName: 'acme' }).expect(201);
    const ownerBody = owner.body as { accountId: string; apiKey: string };
    const other = await request(app.getHttpServer()).post('/accounts').send({ orgName: 'othercorp' }).expect(201);
    const otherBody = other.body as { apiKey: string };
    const repo = await reposRepo.save(
      reposRepo.create({ repoId: 'acme/private-widgets', accountId: ownerBody.accountId, visibility: 'private' }),
    );
    const insertResult = await submissionsRepo.insert({
      repoId: repo.id,
      score: '50',
      level: { index: 1, name: 'L1' },
      dimensions: [],
      checks: [{ id: 'CTX-01', dimension: 'context', title: 'Has AGENTS.md', points: 5, earned: 5, passed: true, evidence: 'found' }],
      frameworkMapping: {},
      commitSha: 'a'.repeat(40),
      scannedAt: new Date(),
      verified: false,
    });
    const submissionId = insertResult.identifiers[0]?.id as string;

    const { accreditor, privateKey, keyId } = await registerAccreditorAndKey('nist-labs');
    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);
    const createRes = await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(201);

    await request(app.getHttpServer()).get(`/accreditations/${createRes.body.id}`).expect(404);
    await request(app.getHttpServer())
      .get(`/accreditations/${createRes.body.id}`)
      .set('Authorization', `Bearer ${otherBody.apiKey}`)
      .expect(404);
    const ownerRes = await request(app.getHttpServer())
      .get(`/accreditations/${createRes.body.id}`)
      .set('Authorization', `Bearer ${ownerBody.apiKey}`)
      .expect(200);
    expect(ownerRes.body.id).toBe(createRes.body.id);

    await request(app.getHttpServer()).get(`/submissions/${submissionId}/accreditations`).expect(404);
    const ownerListRes = await request(app.getHttpServer())
      .get(`/submissions/${submissionId}/accreditations`)
      .set('Authorization', `Bearer ${ownerBody.apiKey}`)
      .expect(200);
    expect(ownerListRes.body).toHaveLength(1);
  });

  it('two different accreditors evaluating the same submission both persist independently (no upsert)', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme');
    const first = await registerAccreditorAndKey('nist-labs');
    const second = await registerAccreditorAndKey('owasp-labs');

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };

    await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(
        accreditationBody(fields, {
          accreditorId: first.accreditor.accreditorId,
          keyId: first.keyId,
          signature: signAccreditation(first.privateKey, fields),
        }),
      )
      .expect(201);

    const secondFields: CanonicalAccreditationFields = { ...fields, verdict: 'fail' };
    await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(
        accreditationBody(secondFields, {
          accreditorId: second.accreditor.accreditorId,
          keyId: second.keyId,
          signature: signAccreditation(second.privateKey, secondFields),
        }),
      )
      .expect(201);

    const listRes = await request(app.getHttpServer()).get(`/submissions/${submissionId}/accreditations`).expect(200);
    expect(listRes.body).toHaveLength(2);
  });

  it('survives real Postgres jsonb key reordering: GET response breakdown re-canonicalizes and re-verifies against the original signature', async () => {
    const { submissionId } = await registerAccountAndSubmitEvidence('acme');
    const { accreditor, privateKey, publicKeyBase64, keyId } = await registerAccreditorAndKey('nist-labs');

    // Deliberately NOT already in jsonb's own length-then-lexicographic storage order (Map(3),
    // Govern(6), Manage(6), Measure(7)) -- insertion order here is arbitrary, proving the fix
    // works regardless of what Postgres does to it on write.
    const reorderedBreakdown = {
      functions: { Manage: true, Govern: true, Measure: true, Map: false },
      atRiskOwaspIds: ['LLM03'],
    };
    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'fail',
      breakdown: reorderedBreakdown,
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);

    const createRes = await request(app.getHttpServer())
      .post(`/submissions/${submissionId}/accreditations`)
      .send(accreditationBody(fields, { accreditorId: accreditor.accreditorId, keyId, signature }))
      .expect(201);

    // Fetch back via the real read path -- this is the exact response
    // `accreditor verify-accreditation` (Phase 4, not yet built) will rebuild its canonical
    // payload from. Postgres jsonb may have reordered `breakdown`'s object keys on storage.
    const getRes = await request(app.getHttpServer()).get(`/accreditations/${createRes.body.id}`).expect(200);

    const rebuiltCanonical = buildAccreditationCanonicalPayload({
      submissionId: getRes.body.submissionId,
      profileId: getRes.body.profileId,
      profileVersion: getRes.body.profileVersion,
      verdict: getRes.body.verdict,
      breakdown: getRes.body.breakdown,
      issuedAt: getRes.body.issuedAt,
    });

    const isValid = verifyEd25519(publicKeyBase64, rebuiltCanonical, getRes.body.signature as string);
    expect(isValid).toBe(true);
  });
});
