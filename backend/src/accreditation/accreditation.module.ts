import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Accreditor } from './entities/accreditor.entity';
import { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';
import { Accreditation } from './entities/accreditation.entity';
import { Submission } from '../submissions/entities/submission.entity';
import { Account } from '../accounts/entities/account.entity';
import { AccreditorApiKeyGuard } from './auth/accreditor-api-key.guard';
import { OptionalApiKeyGuard } from '../auth/optional-api-key.guard';
import { AccreditorsController } from './accreditors.controller';
import { AccreditationController } from './accreditation.controller';
import { AccreditorsService } from './accreditors.service';
import { AccreditorSigningKeysService } from './accreditor-signing-keys.service';
import { AccreditationsService } from './accreditations.service';
import { AccreditationEvidenceService } from './accreditation-evidence.service';

@Module({
  imports: [TypeOrmModule.forFeature([Accreditor, AccreditorSigningKey, Accreditation, Submission, Account])],
  controllers: [AccreditorsController, AccreditationController],
  providers: [
    AccreditorsService,
    AccreditorSigningKeysService,
    AccreditorApiKeyGuard,
    AccreditationsService,
    AccreditationEvidenceService,
    OptionalApiKeyGuard,
  ],
  exports: [AccreditorsService],
})
export class AccreditationModule {}
