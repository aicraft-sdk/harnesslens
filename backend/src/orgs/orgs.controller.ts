import { Controller, Get, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { OptionalApiKeyGuard } from '../auth/optional-api-key.guard';
import type { Account } from '../accounts/entities/account.entity';
import { OrgRollupService } from './org-rollup.service';

interface RequestWithAccount {
  account?: Account;
}

@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgRollupService: OrgRollupService) {}

  @Get(':org/rollup')
  @UseGuards(OptionalApiKeyGuard)
  async getRollup(@Param('org') org: string, @Req() req: RequestWithAccount) {
    const requestingAccountId = req.account?.orgName === org ? req.account.id : null;
    const rollup = await this.orgRollupService.getRollup(org, requestingAccountId);
    if (rollup.repoCount === 0) {
      // Argument-less NotFoundException so the never-seen-org, zero-repo-org, and
      // only-private-repos-and-unauthorized cases all produce an identical response shape
      // (status, body, headers) -- deliberate, load-bearing (matches QueryController's own
      // indistinguishable-404 pattern; see design doc's Empty-Org-State Contract).
      throw new NotFoundException();
    }
    return rollup;
  }
}
