import { randomBytes } from 'node:crypto';
import { PostgreSqlContainer, type StartedPostgreSqlContainer } from '@testcontainers/postgresql';
import { DataSource, type Repository } from 'typeorm';
import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { Account } from '../../src/accounts/entities/account.entity';
import { SigningKey } from '../../src/signing-keys/entities/signing-key.entity';
import { Repo } from '../../src/repos/entities/repo.entity';
import { Submission } from '../../src/submissions/entities/submission.entity';
import { RejectedSubmission } from '../../src/submissions/entities/rejected-submission.entity';
import { InitSchema1786633235167 } from '../../src/migrations/1786633235167-InitSchema';
import { AddChecksToSubmissions1787126020558 } from '../../src/migrations/1787126020558-AddChecksToSubmissions';
import { AddAccreditorTables1787314113745 } from '../../src/migrations/1787314113745-AddAccreditorTables';
import { AddAccreditations1787316949833 } from '../../src/migrations/1787316949833-AddAccreditations';
import { OrgRollupService } from '../../src/orgs/org-rollup.service';

describe('OrgRollupService.getRollup', () => {
  let container: StartedPostgreSqlContainer;
  let ds: DataSource;
  let accountsRepo: Repository<Account>;
  let reposRepo: Repository<Repo>;
  let submissionsRepo: Repository<Submission>;
  let orgRollupService: OrgRollupService;

  beforeAll(async () => {
    container = await new PostgreSqlContainer('postgres:16-alpine').start();
    ds = new DataSource({
      type: 'postgres',
      url: container.getConnectionUri(),
      entities: [Account, SigningKey, Repo, Submission, RejectedSubmission],
      migrations: [InitSchema1786633235167, AddChecksToSubmissions1787126020558, AddAccreditorTables1787314113745, AddAccreditations1787316949833],
    });
    await ds.initialize();
    await ds.runMigrations();
    accountsRepo = ds.getRepository(Account);
    reposRepo = ds.getRepository(Repo);
    submissionsRepo = ds.getRepository(Submission);
    orgRollupService = new OrgRollupService(accountsRepo, reposRepo, submissionsRepo);
  }, 60_000);

  afterAll(async () => {
    await ds.destroy();
    await container.stop();
  });

  beforeEach(async () => {
    await ds.query('TRUNCATE TABLE submissions, repos, accounts RESTART IDENTITY CASCADE');
  });

  async function createAccount(orgName: string) {
    return accountsRepo.save(accountsRepo.create({ orgName, apiKeyHash: randomBytes(32).toString('hex') }));
  }

  async function seedSubmission(
    accountId: string,
    repoId: string,
    overrides: {
      score?: string;
      level?: { index: number; name: string };
      visibility?: 'public' | 'private';
      scannedAt?: string;
    } = {},
    existingRepo?: Repo,
  ) {
    const repo =
      existingRepo ??
      (await reposRepo.save(
        reposRepo.create({ repoId, accountId, visibility: overrides.visibility ?? 'public' }),
      ));
    await submissionsRepo.insert({
      repoId: repo.id,
      score: overrides.score ?? '50',
      level: overrides.level ?? { index: 1, name: 'L1' },
      dimensions: [],
      frameworkMapping: {},
      commitSha: 'a'.repeat(40),
      scannedAt: overrides.scannedAt ? new Date(overrides.scannedAt) : new Date(),
      verified: false,
    });
    return repo;
  }

  it('aggregates 2 public repos in the same org into a correct rollup', async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/gadgets', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup).toMatchObject({
      org: 'acme',
      repoCount: 2,
      averageScorePercent: 55,
      averageLevelIndex: 2,
      levelCounts: { Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 },
    });
  });

  it('only counts the LATEST submission per repo, not every historical row', async () => {
    const account = await createAccount('acme');
    const repo = await seedSubmission(account.id, 'acme/widgets', { score: '10', scannedAt: '2026-08-01T00:00:00Z', visibility: 'public' });
    await seedSubmission(account.id, 'acme/widgets', { score: '90', scannedAt: '2026-08-10T00:00:00Z', visibility: 'public' }, repo);

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.repoCount).toBe(1);
    expect(rollup.averageScorePercent).toBe(90);
  });

  it('excludes private repos when requestingAccountId is null', async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/secret', { score: '50', visibility: 'private' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.repoCount).toBe(0);
  });

  it('handles an unrecognized level.name without dropping or crashing', async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/widgets', { score: '50', level: { index: 2, name: 'Some Future Level' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.levelCounts['Some Future Level']).toBe(1);
    expect(rollup.repoCount).toBe(1);
  });

  it('returns the zero-repo shape for an org with no matching repos, never throws', async () => {
    const rollup = await orgRollupService.getRollup('nonexistent-org', null);
    expect(rollup).toMatchObject({ org: 'nonexistent-org', repoCount: 0, averageScorePercent: 0, averageLevelIndex: 0 });
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 0, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 0 });
  });

  it("golden-file parity with src/multi-repo.spec.ts's level-0/level-4 fixture-pair test (see that file)", async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/repo-zero', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/repo-four', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    // IDENTICAL to src/multi-repo.spec.ts Task 0.1's golden numbers for the 4 shared fields.
    expect(rollup.repoCount).toBe(2);
    expect(rollup.averageScorePercent).toBe(55);
    expect(rollup.averageLevelIndex).toBe(2);
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 });
  });
});
