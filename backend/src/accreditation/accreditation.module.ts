import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Accreditor } from './entities/accreditor.entity';
import { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';
import { AccreditorApiKeyGuard } from './auth/accreditor-api-key.guard';
import { AccreditorsController } from './accreditors.controller';
import { AccreditorsService } from './accreditors.service';
import { AccreditorSigningKeysService } from './accreditor-signing-keys.service';

@Module({
  imports: [TypeOrmModule.forFeature([Accreditor, AccreditorSigningKey])],
  controllers: [AccreditorsController],
  providers: [AccreditorsService, AccreditorSigningKeysService, AccreditorApiKeyGuard],
  exports: [AccreditorsService],
})
export class AccreditationModule {}
