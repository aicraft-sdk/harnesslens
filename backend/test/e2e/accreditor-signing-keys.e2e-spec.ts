import { Test } from '@nestjs/testing';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource } from 'typeorm';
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
import { InitSchema1786633235167 } from '../../src/migrations/1786633235167-InitSchema';
import { AddChecksToSubmissions1787126020558 } from '../../src/migrations/1787126020558-AddChecksToSubmissions';
import { AddAccreditorTables1787314113745 } from '../../src/migrations/1787314113745-AddAccreditorTables';
import { AddAccreditations1787316949833 } from '../../src/migrations/1787316949833-AddAccreditations';
import { createGlobalValidationPipe } from '../../src/common/validation-pipe.factory';

const publicKeyBase64 = 'QIzp4l41mSRXOuI9o/eZsymtnu0iJx9mcQyXpaOGkws=';

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  const migrationDs = new DataSource({
    type: 'postgres',
    url: container.getConnectionUri(),
    entities: [Account, SigningKey, Repo, Submission, RejectedSubmission, Accreditor, AccreditorSigningKey],
    migrations: [InitSchema1786633235167, AddChecksToSubmissions1787126020558, AddAccreditorTables1787314113745, AddAccreditations1787316949833],
  });
  await migrationDs.initialize();
  await migrationDs.runMigrations();
  await migrationDs.destroy();
}, 60_000);

afterAll(async () => {
  await container.stop();
});

describe('POST /accreditors/:accreditorId/signing-keys', () => {
  let app: import('@nestjs/common').INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    dataSource = moduleRef.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE accreditors, accreditor_signing_keys RESTART IDENTITY CASCADE');
  });

  async function registerAccreditor(name: string) {
    const res = await request(app.getHttpServer()).post('/accreditors').send({ name }).expect(201);
    return res.body as { accreditorId: string; apiKey: string };
  }

  it('registers a public key for the authenticated accreditor -> 201 { keyId }', async () => {
    const accreditor = await registerAccreditor('nist-labs');

    const res = await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: publicKeyBase64 })
      .expect(201);

    expect(res.body.keyId).toEqual(expect.any(String));
    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    const row = await signingKeysRepo.findOneBy({ keyId: res.body.keyId });
    expect(row?.accreditorId).toBe(accreditor.accreditorId);
    expect(row?.publicKey).toBe(publicKeyBase64);
    expect(row?.revokedAt).toBeNull();
  });

  it('rejects registration with no Authorization header -> 401, no key persisted', async () => {
    const accreditor = await registerAccreditor('nist-labs');

    await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .send({ publicKey: publicKeyBase64 })
      .expect(401);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    expect(await signingKeysRepo.count()).toBe(0);
  });

  it('rejects registration for :accreditorId that does not match the authenticated accreditor -> 403, no key persisted', async () => {
    const accreditor = await registerAccreditor('nist-labs');
    const otherAccreditor = await registerAccreditor('other-accreditor');

    await request(app.getHttpServer())
      .post(`/accreditors/${otherAccreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: publicKeyBase64 })
      .expect(403);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    expect(await signingKeysRepo.count()).toBe(0);
  });

  it('rejects registration of a malformed publicKey (not 32 raw bytes) -> 400, at registration time', async () => {
    const accreditor = await registerAccreditor('nist-labs');

    await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: 'dG9vLXNob3J0' }) // valid base64, decodes to only 8 bytes
      .expect(400);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    expect(await signingKeysRepo.count()).toBe(0);
  });
});

describe('DELETE /accreditors/:accreditorId/signing-keys/:keyId', () => {
  let app: import('@nestjs/common').INestApplication;
  let dataSource: DataSource;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    app.useGlobalPipes(createGlobalValidationPipe());
    await app.init();
    dataSource = moduleRef.get(DataSource);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    await dataSource.query('TRUNCATE TABLE accreditors, accreditor_signing_keys RESTART IDENTITY CASCADE');
  });

  async function registerAccreditor(name: string) {
    const res = await request(app.getHttpServer()).post('/accreditors').send({ name }).expect(201);
    return res.body as { accreditorId: string; apiKey: string };
  }

  async function registerKey(accreditor: { accreditorId: string; apiKey: string }) {
    const res = await request(app.getHttpServer())
      .post(`/accreditors/${accreditor.accreditorId}/signing-keys`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .send({ publicKey: publicKeyBase64 })
      .expect(201);
    return res.body.keyId as string;
  }

  it('owner can revoke their own key -- key is marked revoked in storage', async () => {
    const accreditor = await registerAccreditor('nist-labs');
    const keyId = await registerKey(accreditor);

    await request(app.getHttpServer())
      .delete(`/accreditors/${accreditor.accreditorId}/signing-keys/${keyId}`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .expect(204);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    const row = await signingKeysRepo.findOneBy({ keyId });
    expect(row?.revokedAt).not.toBeNull();
  });

  it('rejects revocation with no Authorization header -> 401, key not revoked', async () => {
    const accreditor = await registerAccreditor('nist-labs');
    const keyId = await registerKey(accreditor);

    await request(app.getHttpServer())
      .delete(`/accreditors/${accreditor.accreditorId}/signing-keys/${keyId}`)
      .expect(401);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    const row = await signingKeysRepo.findOneBy({ keyId });
    expect(row?.revokedAt).toBeNull();
  });

  it('rejects revocation for :accreditorId that does not match the authenticated accreditor -> 403', async () => {
    const accreditor = await registerAccreditor('nist-labs');
    const otherAccreditor = await registerAccreditor('other-accreditor');
    const keyId = await registerKey(accreditor);

    await request(app.getHttpServer())
      .delete(`/accreditors/${otherAccreditor.accreditorId}/signing-keys/${keyId}`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .expect(403);
  });

  it("a different accreditor cannot revoke someone else's key -- 404, not 403 (no existence leak)", async () => {
    const accreditor = await registerAccreditor('nist-labs');
    const otherAccreditor = await registerAccreditor('other-accreditor');
    const keyId = await registerKey(accreditor);

    await request(app.getHttpServer())
      .delete(`/accreditors/${otherAccreditor.accreditorId}/signing-keys/${keyId}`)
      .set('Authorization', `Bearer ${otherAccreditor.apiKey}`)
      .expect(404);

    const signingKeysRepo = dataSource.getRepository(AccreditorSigningKey);
    const row = await signingKeysRepo.findOneBy({ keyId });
    expect(row?.revokedAt).toBeNull();
  });

  it('revoking an unknown keyId under one\'s own accreditor -> 404', async () => {
    const accreditor = await registerAccreditor('nist-labs');

    await request(app.getHttpServer())
      .delete(`/accreditors/${accreditor.accreditorId}/signing-keys/00000000-0000-0000-0000-000000000000`)
      .set('Authorization', `Bearer ${accreditor.apiKey}`)
      .expect(404);
  });
});
