import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Account } from '../accounts/entities/account.entity';
import { OptionalApiKeyGuard } from '../auth/optional-api-key.guard';
import { Repo } from '../repos/entities/repo.entity';
import { Submission } from '../submissions/entities/submission.entity';
import { OrgsController } from './orgs.controller';
import { OrgRollupService } from './org-rollup.service';

@Module({
  imports: [TypeOrmModule.forFeature([Account, Repo, Submission])],
  controllers: [OrgsController],
  providers: [OrgRollupService, OptionalApiKeyGuard],
})
export class OrgsModule {}
