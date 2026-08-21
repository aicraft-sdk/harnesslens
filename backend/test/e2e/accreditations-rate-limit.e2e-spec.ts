import { generateKeyPairSync, sign, type KeyObject } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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

function rawPublicKeyBase64(publicKey: KeyObject): string {
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string };
  return Buffer.from(jwk.x, 'base64url').toString('base64');
}

function signAccreditation(privateKey: KeyObject, fields: CanonicalAccreditationFields): string {
  const canonical = buildAccreditationCanonicalPayload(fields);
  return sign(null, Buffer.from(canonical, 'utf8'), privateKey).toString('base64');
}

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  process.env.SUBMIT_RATE_LIMIT_PER_MIN = '5';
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
  delete process.env.SUBMIT_RATE_LIMIT_PER_MIN;
});

describe('POST /submissions/:id/accreditations rate limiting', () => {
  it('returns 429 after exceeding SUBMIT_RATE_LIMIT_PER_MIN requests from one IP, no accreditations row written for the 429 itself', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    const app = moduleRef.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    const dataSource = moduleRef.get(DataSource);
    const accreditationsRepo = dataSource.getRepository(Accreditation);

    // Golden-path fixture, signed once and reused -- a rejected (429) attempt must never persist a
    // row, and a rate-limited caller never reaches the service layer at all.
    const accountRes = await request(app.getHttpServer()).post('/accounts').send({ orgName: 'acme' }).expect(201);
    const account = accountRes.body as { accountId: string };
    const submissionRes = await request(app.getHttpServer())
      .post('/submissions')
      .send({
        repoId: 'acme/widgets',
        score: 90,
        level: { index: 4, name: 'L4' },
        dimensions: [],
        checks: [
          { id: 'CTX-01', dimension: 'context', title: 'Has AGENTS.md', points: 5, earned: 5, passed: true, evidence: 'found' },
        ],
        frameworkMapping: {},
        commitSha: 'a'.repeat(40),
        scannedAt: '2026-08-21T00:00:00.000Z',
      })
      .expect(201);
    const submissionId = submissionRes.body.id as string;
    void account;

    const accreditorRes = await request(app.getHttpServer()).post('/accreditors').send({ name: 'nist-labs' }).expect(201);
    const accreditor = accreditorRes.body as { accreditorId: string; apiKey: string };
    const { publicKey, privateKey } = generateKeyPairSync('ed25519');
    const keyRes = await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: rawPublicKeyBase64(publicKey) })
      .expect(201);
    const keyId = keyRes.body.keyId as string;

    const fields: CanonicalAccreditationFields = {
      submissionId,
      profileId: 'nist-owasp-baseline-v1',
      profileVersion: '1.0.0',
      verdict: 'pass',
      breakdown: { functions: {} },
      issuedAt: '2026-08-21T00:00:00.000Z',
    };
    const signature = signAccreditation(privateKey, fields);
    const { submissionId: _submissionId, ...bodyFields } = fields;
    const body = { accreditorId: accreditor.accreditorId, keyId, ...bodyFields, signature };

    const limit = Number(process.env.SUBMIT_RATE_LIMIT_PER_MIN ?? 30);
    for (let i = 0; i < limit; i++) {
      await request(app.getHttpServer()).post(`/submissions/${submissionId}/accreditations`).send(body);
    }
    const countBefore429 = await accreditationsRepo.count();
    await request(app.getHttpServer()).post(`/submissions/${submissionId}/accreditations`).send(body).expect(429);

    // Rate limiting exists to protect the DB from abuse-volume load -- the 429 itself must never
    // reach AccreditationsService.create, so the row count is unchanged by the 429 request.
    expect(await accreditationsRepo.count()).toBe(countBefore429);

    await app.close();
  });
});
