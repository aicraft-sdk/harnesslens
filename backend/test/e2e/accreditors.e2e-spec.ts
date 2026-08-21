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

describe('POST /accreditors', () => {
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
    await dataSource.query('TRUNCATE TABLE accreditors RESTART IDENTITY CASCADE');
  });

  it('POST /accreditors { name } -> 201 { accreditorId, apiKey }, apiKey is never persisted in plaintext', async () => {
    const res = await request(app.getHttpServer()).post('/accreditors').send({ name: 'nist-labs' }).expect(201);
    expect(res.body.apiKey).toMatch(/^[A-Za-z0-9_-]{32,}$/);
    const accreditorsRepo = dataSource.getRepository(Accreditor);
    const row = await accreditorsRepo.findOneBy({ id: res.body.accreditorId });
    expect(row?.apiKeyHash).not.toBe(res.body.apiKey);
    expect(row?.apiKeyHash).toHaveLength(64); // sha256 hex
  });

  it('POST /accreditors with a duplicate name -> 409', async () => {
    await request(app.getHttpServer()).post('/accreditors').send({ name: 'nist-labs' }).expect(201);
    await request(app.getHttpServer()).post('/accreditors').send({ name: 'nist-labs' }).expect(409);
  });

  it('POST /accreditors called repeatedly with no Authorization header -> succeeds every time (deliberately unthrottled, mirrors POST /accounts)', async () => {
    await request(app.getHttpServer()).post('/accreditors').send({ name: 'accreditor-a' }).expect(201);
    await request(app.getHttpServer()).post('/accreditors').send({ name: 'accreditor-b' }).expect(201);
    await request(app.getHttpServer()).post('/accreditors').send({ name: 'accreditor-c' }).expect(201);
  });
});
