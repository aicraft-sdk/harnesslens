import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Account } from '../accounts/entities/account.entity';
import { Repo } from '../repos/entities/repo.entity';
import { Submission } from '../submissions/entities/submission.entity';

export interface OrgRollup {
  org: string;
  repoCount: number;
  averageScorePercent: number;
  averageLevelIndex: number;
  levelCounts: Record<string, number>;
}

// Duplicated from src/level-requirements.ts's LEVEL_NAMES export -- no npm workspace link between
// this package and the CLI (see plan's Durable Decision 3). Kept in sync by the golden-file
// parity test (src/multi-repo.spec.ts's golden test + this file's own parity test), not by import.
const ORG_ROLLUP_LEVEL_NAMES = ['Unharnessed', 'Documented', 'Guided', 'Sensing', 'Self-correcting'] as const;

// Duplicated from computeRollup's own rounding formula (src/multi-repo.ts) -- see the plan's
// "rollup arithmetic is duplicated, not imported" decision.
function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

interface TotalsRow {
  repoCount: number;
  avgScore: string;
  avgLevelIndex: string;
}

interface LevelCountRow {
  levelName: string;
  count: number;
}

const LATEST_CTE = `
  WITH latest AS (
    SELECT DISTINCT ON (s.repo_id)
      s.score AS score,
      s.level AS level
    FROM submissions s
    INNER JOIN repos r ON r.id = s.repo_id
    INNER JOIN accounts a ON a.id = r.account_id
    WHERE a.org_name = $1
      AND (r.visibility = 'public' OR ($2::uuid IS NOT NULL AND r.account_id = $2))
    ORDER BY s.repo_id, s.scanned_at DESC, s.submitted_at DESC
  )
`;

@Injectable()
export class OrgRollupService {
  constructor(
    @InjectRepository(Account) private readonly accountsRepo: Repository<Account>,
    @InjectRepository(Repo) private readonly reposRepo: Repository<Repo>,
    @InjectRepository(Submission) private readonly submissionsRepo: Repository<Submission>,
  ) {}

  /**
   * Aggregates `org`'s currently-visible-to-the-caller repos' latest submissions into an
   * `OrgRollup`. Only includes a private repo's latest submission when `requestingAccountId` is
   * non-null AND matches that repo's `accountId` -- enforced entirely at the SQL layer
   * (`r.account_id = $2`), never by a conditional branch in application code. Never throws for an
   * unknown org; returns the zero-repo shape instead.
   */
  async getRollup(org: string, requestingAccountId: string | null): Promise<OrgRollup> {
    const totalsRows: TotalsRow[] = await this.submissionsRepo.query(
      `${LATEST_CTE}
      SELECT
        COUNT(*)::int AS "repoCount",
        COALESCE(AVG(score), 0) AS "avgScore",
        COALESCE(AVG((level->>'index')::numeric), 0) AS "avgLevelIndex"
      FROM latest`,
      [org, requestingAccountId],
    );
    const totals = totalsRows[0]!;
    const repoCount = Number(totals.repoCount);

    const levelCountRows: LevelCountRow[] = await this.submissionsRepo.query(
      `${LATEST_CTE}
      SELECT level->>'name' AS "levelName", COUNT(*)::int AS "count"
      FROM latest
      GROUP BY level->>'name'`,
      [org, requestingAccountId],
    );

    const levelCounts: Record<string, number> = {};
    for (const name of ORG_ROLLUP_LEVEL_NAMES) levelCounts[name] = 0;
    for (const row of levelCountRows) levelCounts[row.levelName] = Number(row.count);

    return {
      org,
      repoCount,
      averageScorePercent: round2(Number(totals.avgScore)),
      averageLevelIndex: round2(Number(totals.avgLevelIndex)),
      levelCounts,
    };
  }
}
