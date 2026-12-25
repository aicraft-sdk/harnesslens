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
    orgRollupService = new OrgRollupService(submissionsRepo);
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
      // `index` is optional here (unlike the real, DTO-enforced shape) specifically so tests can
      // simulate a malformed `level` jsonb value (e.g. via a future migration/backfill/direct-seed
      // path) that the DTO itself would never allow -- see the "malformed level" test below.
      level?: { index?: number; name: string };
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
    await seedSubmission(account.id, 'acme/repo-zero', { score: '14', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/repo-four', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    // IDENTICAL to src/multi-repo.spec.ts Task 0.1's golden numbers for the 4 shared fields.
    expect(rollup.repoCount).toBe(2);
    expect(rollup.averageScorePercent).toBe(54.5);
    expect(rollup.averageLevelIndex).toBe(2);
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 });
  });

  it('correctly represents a repo whose level.name is the string "__proto__" -- never a silent drop', async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/dunder', { score: '50', level: { index: 2, name: '__proto__' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.repoCount).toBe(2);
    // `hasOwnProperty` (not bracket access) rules out the case where the string silently landed
    // on the object's actual prototype instead of becoming a real own key.
    expect(Object.prototype.hasOwnProperty.call(rollup.levelCounts, '__proto__')).toBe(true);
    expect(rollup.levelCounts['__proto__']).toBe(1);
    const sumOfLevelCounts = Object.values(rollup.levelCounts).reduce((a, b) => a + b, 0);
    expect(sumOfLevelCounts).toBe(rollup.repoCount);
  });

  it('rounds averageScorePercent/averageLevelIndex identically to computeRollup\'s Math.round(n*100)/100 formula for a genuine non-integer, rounding-boundary case', async () => {
    const account = await createAccount('acme');
    // Sum of scores (266.66) / 4 repos = 66.665 exactly -- multiplying by 100 lands the value at
    // (or a hair past, due to float64 representation) the x.xx5 rounding boundary that
    // Math.round(n*100)/100 must resolve consistently.
    await seedSubmission(account.id, 'acme/repo-a', { score: '66.66', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/repo-b', { score: '66.66', level: { index: 1, name: 'Documented' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/repo-c', { score: '66.66', level: { index: 2, name: 'Guided' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/repo-d', { score: '66.68', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    // Independently computed (not read from the implementation) using the same documented
    // rounding formula (Durable Decision 3: `Math.round(x * 100) / 100`), applied to the exact
    // arithmetic averages: 266.66/4 = 66.665, (0+1+2+4)/4 = 1.75.
    const round2 = (n: number) => Math.round(n * 100) / 100;
    expect(rollup.repoCount).toBe(4);
    expect(rollup.averageScorePercent).toBe(round2(266.66 / 4));
    expect(rollup.averageScorePercent).toBe(66.67);
    expect(rollup.averageLevelIndex).toBe(round2((0 + 1 + 2 + 4) / 4));
    expect(rollup.averageLevelIndex).toBe(1.75);
  });

  it('excludes a second org\'s public repo from the first org\'s rollup (cross-org isolation)', async () => {
    const acme = await createAccount('acme');
    const otherOrg = await createAccount('other-org');
    await seedSubmission(acme.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(otherOrg.id, 'other-org/rival', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.repoCount).toBe(1);
    expect(rollup.averageScorePercent).toBe(15);
    expect(rollup.averageLevelIndex).toBe(0);
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 0 });
  });

  it("includes the owning account's own private repo when requestingAccountId matches", async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(account.id, 'acme/secret', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'private' });

    const rollup = await orgRollupService.getRollup('acme', account.id);

    expect(rollup.repoCount).toBe(2);
    expect(rollup.averageScorePercent).toBe(55);
    expect(rollup.averageLevelIndex).toBe(2);
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 1, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 1 });
  });

  it('NEVER includes a private repo when requestingAccountId belongs to a DIFFERENT account, even for the correct org string', async () => {
    const owner = await createAccount('acme');
    const attacker = await createAccount('mallory-corp');
    await seedSubmission(owner.id, 'acme/secret', { score: '95', visibility: 'private' });

    // Simulates a caller who is authenticated as SOME account but passes 'acme' as the org --
    // the controller (Task 1.1/2.2) would never construct this call in practice (it only ever
    // passes attacker.id when req.account.orgName === 'acme', which mallory-corp's account never
    // satisfies), but the SERVICE-level predicate itself must independently reject this too, as a
    // defense-in-depth property, not solely relying on the controller's own check being correct.
    const rollup = await orgRollupService.getRollup('acme', attacker.id);

    expect(rollup.repoCount).toBe(0);
    expect(rollup.levelCounts).toMatchObject({ Unharnessed: 0, Documented: 0, Guided: 0, Sensing: 0, 'Self-correcting': 0 });
  });

  it('a different account requesting its OWN org still never sees ANOTHER org\'s private repo, even when both orgs and both accounts are real', async () => {
    const owner = await createAccount('acme');
    const attacker = await createAccount('mallory-corp');
    await seedSubmission(owner.id, 'acme/widgets', { score: '15', level: { index: 0, name: 'Unharnessed' }, visibility: 'public' });
    await seedSubmission(owner.id, 'acme/secret', { score: '95', level: { index: 4, name: 'Self-correcting' }, visibility: 'private' });
    await seedSubmission(attacker.id, 'mallory-corp/public-thing', { score: '30', level: { index: 1, name: 'Documented' }, visibility: 'public' });

    // Attacker queries acme's rollup while authenticated as themselves (their own valid account id)
    // -- must see exactly the same as an unauthenticated caller (only the public repo).
    const rollup = await orgRollupService.getRollup('acme', attacker.id);

    expect(rollup.repoCount).toBe(1);
    expect(rollup.averageScorePercent).toBe(15);
  });

  it('keeps averageLevelIndex\'s denominator equal to repoCount even when a row\'s level jsonb is missing "index" (defensive-only: not reachable via the current DTO)', async () => {
    const account = await createAccount('acme');
    await seedSubmission(account.id, 'acme/widgets', { score: '50', level: { index: 2, name: 'Guided' }, visibility: 'public' });
    // Simulates a malformed `level` shape (missing `index`) that a future migration/backfill/
    // direct-seed path could introduce -- `CreateSubmissionDto`'s `LevelDto.index` is
    // `@IsNumber()`-required today, so this is not reachable via `POST /submissions`.
    await seedSubmission(account.id, 'acme/malformed', { score: '50', level: { name: 'NoIndex' }, visibility: 'public' });

    const rollup = await orgRollupService.getRollup('acme', null);

    expect(rollup.repoCount).toBe(2);
    // If Postgres's AVG() silently excluded the NULL-index row (its default null-exclusion
    // behavior), the average would be 2/1 = 2, not 2/2 = 1 -- this assertion is what would fail
    // without the guard.
    expect(rollup.averageLevelIndex).toBe(1);
  });
});
