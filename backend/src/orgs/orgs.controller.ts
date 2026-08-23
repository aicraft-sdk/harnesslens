import { BadRequestException, Controller, Get, NotFoundException, Param, Req, UseGuards } from '@nestjs/common';
import { OptionalApiKeyGuard } from '../auth/optional-api-key.guard';
import type { Account } from '../accounts/entities/account.entity';
import { OrgRollupService } from './org-rollup.service';

interface RequestWithAccount {
  account?: Account;
}

// A legitimate org name never contains a control character or approaches this length; rejecting
// both here turns a client typo into a clean 400 instead of a masked Postgres-driver 500 (invalid
// byte sequence for encoding "UTF8") -- see Phase 1 review finding #3.
const ORG_PARAM_MAX_LENGTH = 256;
// eslint-disable-next-line no-control-regex -- deliberately matching C0/DEL control characters.
const ORG_PARAM_CONTROL_CHAR_RE = /[\x00-\x1f\x7f]/;

@Controller('orgs')
export class OrgsController {
  constructor(private readonly orgRollupService: OrgRollupService) {}

  @Get(':org/rollup')
  @UseGuards(OptionalApiKeyGuard)
  async getRollup(@Param('org') org: string, @Req() req: RequestWithAccount) {
    if (org.length > ORG_PARAM_MAX_LENGTH || ORG_PARAM_CONTROL_CHAR_RE.test(org)) {
      throw new BadRequestException('Invalid org parameter');
    }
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
