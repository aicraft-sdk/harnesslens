import { randomBytes } from 'node:crypto';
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
import { InitSchema1786633235167 } from '../../src/migrations/1786633235167-InitSchema';
import { AddChecksToSubmissions1787126020558 } from '../../src/migrations/1787126020558-AddChecksToSubmissions';
import { AddAccreditorTables1787314113745 } from '../../src/migrations/1787314113745-AddAccreditorTables';
import { AddAccreditations1787316949833 } from '../../src/migrations/1787316949833-AddAccreditations';

let container: StartedPostgreSqlContainer;

beforeAll(async () => {
  container = await new PostgreSqlContainer('postgres:16-alpine').start();
  process.env.DATABASE_URL = container.getConnectionUri();
  const migrationDs = new DataSource({
    type: 'postgres',
    url: container.getConnectionUri(),
    entities: [Account, SigningKey, Repo, Submission, RejectedSubmission],
    migrations: [InitSchema1786633235167, AddChecksToSubmissions1787126020558, AddAccreditorTables1787314113745, AddAccreditations1787316949833],
  });
  await migrationDs.initialize();
  await migrationDs.runMigrations();
  await migrationDs.destroy();
}, 60_000);

afterAll(async () => {
  await container.stop();
});

describe('GET /orgs/:org/rollup', () => {
  let app: import('@nestjs/common').INestApplication;
  let dataSource: DataSource;
  let accountsRepo: Repository<Account>;
  let reposRepo: Repository<Repo>;
  let submissionsRepo: Repository<Submission>;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = moduleRef.createNestApplication();
    await app.init();
    dataSource = moduleRef.get(DataSource);
    accountsRepo = dataSource.getRepository(Account);
    reposRepo = dataSource.getRepository(Repo);
    submissionsRepo = dataSource.getRepository(Submission);
  });

  afterAll(async () => {
    await app.close();
  });

  beforeEach(async () => {
    // Each test starts from a clean slate so exact-count/exact-shape assertions below aren't
    // affected by earlier tests sharing the same Testcontainers Postgres.
    await dataSource.query('TRUNCATE TABLE submissions, repos, accounts RESTART IDENTITY CASCADE');
  });

  // Locally-scoped seed helper (not query-public-list.e2e-spec.ts's shared seedSubmission): this
  // endpoint needs a `level` override the shared helper doesn't support (see plan Task 1.2).
  async function seedSubmission(
    repoId: string,
    overrides: { score?: number; level?: { index: number; name: string } } = {},
    repoOverrides: { visibility?: 'public' | 'private' } = {},
  ): Promise<Repo> {
    const orgName = repoId.split('/')[0]!;
    let account = await accountsRepo.findOneBy({ orgName });
    if (!account) {
      account = await accountsRepo.save(
        accountsRepo.create({ orgName, apiKeyHash: randomBytes(32).toString('hex') }),
      );
    }
    let repo = await reposRepo.findOneBy({ repoId });
    if (!repo) {
      repo = await reposRepo.save(
        reposRepo.create({ repoId, accountId: account.id, visibility: repoOverrides.visibility ?? 'public' }),
      );
    }
    await submissionsRepo.insert({
      repoId: repo.id,
      score: String(overrides.score ?? 50),
      level: overrides.level ?? { index: 1, name: 'L1' },
      dimensions: [],
      frameworkMapping: {},
      commitSha: 'a'.repeat(40),
      scannedAt: new Date(),
      verified: false,
    });
    return repo;
  }

  // Mirrors query-private.e2e-spec.ts's registerAccount helper: goes through the real
  // POST /accounts endpoint (not a direct repo insert) so the resulting apiKey is genuinely valid
  // against OptionalApiKeyGuard's hashing/lookup path, not just a DB row that happens to exist.
  async function registerAccount(orgName: string) {
    const res = await request(app.getHttpServer()).post('/accounts').send({ orgName }).expect(201);
    return res.body as { accountId: string; apiKey: string };
  }

  // Seeds a submission for a specific, already-registered account/org (as opposed to
  // seedSubmission above, which auto-creates an account with a throwaway, never-returned API key
  // the moment it first sees a given orgName). Needed here because Task 2.2's tests must seed a
  // private repo under an org whose *real* apiKey (from registerAccount) they already hold, so
  // both an owning-account request and a different-account request can be exercised against the
  // same seeded data.
  async function seedSubmissionForAccount(
    accountId: string,
    repoId: string,
    overrides: { score?: number; level?: { index: number; name: string } } = {},
    repoOverrides: { visibility?: 'public' | 'private' } = {},
  ): Promise<Repo> {
    const repo = await reposRepo.save(
      reposRepo.create({ repoId, accountId, visibility: repoOverrides.visibility ?? 'public' }),
    );
    await submissionsRepo.insert({
      repoId: repo.id,
      score: String(overrides.score ?? 50),
      level: overrides.level ?? { index: 1, name: 'L1' },
      dimensions: [],
      frameworkMapping: {},
      commitSha: 'a'.repeat(40),
      scannedAt: new Date(),
      verified: false,
    });
    return repo;
  }

  it("returns the aggregate for an org's public repos, unauthenticated", async () => {
    await seedSubmission('acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
    await seedSubmission('acme/gadgets', { score: 95, level: { index: 4, name: 'Self-correcting' } });

    const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);

    expect(res.body).toMatchObject({ org: 'acme', repoCount: 2, averageScorePercent: 55, averageLevelIndex: 2 });
  });

  it('returns 404 for an org that has never been seen', async () => {
    const res = await request(app.getHttpServer()).get('/orgs/never-seen/rollup').expect(404);
    expect(res.body).toEqual({ message: 'Not Found', statusCode: 404 });
  });

  it("returns 404 for an org whose only repo is private, unauthenticated", async () => {
    await seedSubmission('acme/secret', { score: 50 }, { visibility: 'private' });
    const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(404);
    expect(res.body).toEqual({ message: 'Not Found', statusCode: 404 });
  });

  it('returns 404 for an org whose account exists but has zero repos', async () => {
    await accountsRepo.save(accountsRepo.create({ orgName: 'acme', apiKeyHash: randomBytes(32).toString('hex') }));
    const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(404);
    expect(res.body).toEqual({ message: 'Not Found', statusCode: 404 });
  });

  it('produces byte-identical 404 bodies across all 3 documented empty-org-state cases', async () => {
    // Case A: never-seen org (no account row at all).
    const neverSeenRes = await request(app.getHttpServer()).get('/orgs/never-seen/rollup').expect(404);

    // Case B: account exists, zero repos.
    await accountsRepo.save(accountsRepo.create({ orgName: 'acme', apiKeyHash: randomBytes(32).toString('hex') }));
    const zeroReposRes = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(404);

    // Case C: account exists, only-private-repo, unauthenticated.
    await seedSubmission('other-org/secret', { score: 50 }, { visibility: 'private' });
    const privateOnlyRes = await request(app.getHttpServer()).get('/orgs/other-org/rollup').expect(404);

    expect(zeroReposRes.status).toBe(neverSeenRes.status);
    expect(zeroReposRes.body).toEqual(neverSeenRes.body);
    expect(privateOnlyRes.status).toBe(neverSeenRes.status);
    expect(privateOnlyRes.body).toEqual(neverSeenRes.body);
  });

  it('excludes a private repo from an unauthenticated org rollup that also has public repos', async () => {
    await seedSubmission('acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
    await seedSubmission('acme/secret', { score: 95 }, { visibility: 'private' });

    const res = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);

    expect(res.body.repoCount).toBe(1);
    expect(res.body.averageScorePercent).toBe(15);
  });

  it("an authenticated owning account sees its private repos folded into its own org rollup", async () => {
    const { apiKey } = await registerAccount('acme');
    const account = await accountsRepo.findOneByOrFail({ orgName: 'acme' });
    await seedSubmissionForAccount(account.id, 'acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
    await seedSubmissionForAccount(account.id, 'acme/secret', { score: 95, level: { index: 4, name: 'Self-correcting' } }, { visibility: 'private' });

    const res = await request(app.getHttpServer())
      .get('/orgs/acme/rollup')
      .set('Authorization', `Bearer ${apiKey}`)
      .expect(200);

    expect(res.body).toMatchObject({
      org: 'acme',
      repoCount: 2,
      averageScorePercent: 55,
      averageLevelIndex: 2,
      levelCounts: { Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 },
    });
  });

  it("an authenticated DIFFERENT account sees the exact same response body as an unauthenticated caller -- never a partial leak", async () => {
    const { apiKey: malloryKey } = await registerAccount('mallory-corp');
    const acmeAccount = await accountsRepo.save(accountsRepo.create({ orgName: 'acme', apiKeyHash: randomBytes(32).toString('hex') }));
    await seedSubmissionForAccount(acmeAccount.id, 'acme/widgets', { score: 15, level: { index: 0, name: 'Unharnessed' } });
    await seedSubmissionForAccount(acmeAccount.id, 'acme/secret', { score: 95, level: { index: 4, name: 'Self-correcting' } }, { visibility: 'private' });

    const unauthenticatedRes = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);
    const nonOwnerRes = await request(app.getHttpServer())
      .get('/orgs/acme/rollup')
      .set('Authorization', `Bearer ${malloryKey}`)
      .expect(200);

    // Direct full-body comparison (not spot-checking individual fields) -- proves the
    // non-owning-but-validly-authenticated caller gets byte-identical output to an unauthenticated
    // caller, with no partial leak (e.g. a correct repoCount but a wrong levelCounts) possible.
    expect(nonOwnerRes.body).toEqual(unauthenticatedRes.body);
    expect(nonOwnerRes.body.repoCount).toBe(1);
    expect(nonOwnerRes.body.averageScorePercent).toBe(15);
  });

  it('a malformed Authorization header degrades to unauthenticated, never 401/500, for this read endpoint', async () => {
    await seedSubmission('acme/widgets', { score: 15 });

    const res = await request(app.getHttpServer())
      .get('/orgs/acme/rollup')
      .set('Authorization', 'not-a-bearer-token')
      .expect(200);

    expect(res.body.repoCount).toBe(1);
  });

  it('a syntactically valid Bearer token that matches no account degrades to unauthenticated, never 401/500', async () => {
    // Unlike the "malformed header" test above (no `Bearer ` prefix at all -- hits the guard's
    // trivial early-return), this exercises the guard's real crypto + DB-lookup path: a
    // `Bearer `-prefixed token gets sha256-hashed and looked up via
    // `accountsRepo.findOneBy({ apiKeyHash })`, which returns null here since no account was ever
    // registered with this token. That must still degrade to unauthenticated, not reject.
    await seedSubmission('acme/widgets', { score: 15 });

    const unauthenticatedRes = await request(app.getHttpServer()).get('/orgs/acme/rollup').expect(200);
    const unknownKeyRes = await request(app.getHttpServer())
      .get('/orgs/acme/rollup')
      .set('Authorization', 'Bearer some-random-token-that-matches-no-account')
      .expect(200);

    expect(unknownKeyRes.body).toEqual(unauthenticatedRes.body);
    expect(unknownKeyRes.body.repoCount).toBe(1);
  });

  it('rejects an :org param containing a control character with 400, not a masked 500 from Postgres', async () => {
    const res = await request(app.getHttpServer()).get('/orgs/a%00b/rollup').expect(400);
    expect(res.body).toMatchObject({ statusCode: 400 });
  });

  // NestJS's route matcher never invokes a ":org" param on an empty path segment -- the request
  // falls through to the platform-level catch-all 404 before OrgsController.getRollup runs at
  // all. That produces a genuinely different (but still honest, never masked) 404 body than the
  // controller's own deliberate NotFoundException() shape asserted above. This test documents
  // that gap as intentional, current behavior so it can't silently regress -- see Phase 1 review
  // finding #1. Judged too risky to "fix" via a route regex/alias: a permissive :org pattern
  // (e.g. `:org(.*)`) would also start matching multi-segment paths like /orgs/a/b/rollup that
  // don't match today, which is a routing behavior change out of scope for this remediation.
  it('GET /orgs//rollup (empty org segment) never reaches the controller -- returns Nest\'s platform-level 404, not the controller\'s NotFoundException() shape', async () => {
    const res = await request(app.getHttpServer()).get('/orgs//rollup').expect(404);
    expect(res.body).toEqual({ message: 'Cannot GET /orgs//rollup', error: 'Not Found', statusCode: 404 });
  });
});
