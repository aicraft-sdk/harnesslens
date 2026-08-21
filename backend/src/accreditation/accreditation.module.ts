import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { Accreditor } from './entities/accreditor.entity';
import { AccreditorsController } from './accreditors.controller';
import { AccreditorsService } from './accreditors.service';

@Module({
  imports: [TypeOrmModule.forFeature([Accreditor])],
  controllers: [AccreditorsController],
  providers: [AccreditorsService],
  exports: [AccreditorsService],
})
export class AccreditationModule {}
