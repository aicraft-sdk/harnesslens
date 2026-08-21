import {
  BadRequestException,
  Body,
  Controller,
  Get,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { CreateAccreditationDto } from './dto/create-accreditation.dto';
import { AccreditationsService } from './accreditations.service';
import { AccreditationEvidenceService } from './accreditation-evidence.service';
import { OptionalApiKeyGuard } from '../auth/optional-api-key.guard';
import type { Account } from '../accounts/entities/account.entity';

interface RequestWithAccount {
  account?: Account;
}

// This controller owns both the write path (POST /submissions/:id/accreditations, created in Task
// 2.1) and the read routes (GET /accreditations/:id, GET /submissions/:id/accreditations, added
// here in Task 2.3) -- kept in one file since both surfaces share the `accreditations` resource.
@Controller()
export class AccreditationController {
  constructor(
    private readonly accreditationsService: AccreditationsService,
    private readonly evidenceService: AccreditationEvidenceService,
  ) {}

  @Post('submissions/:id/accreditations')
  @HttpCode(201)
  async create(@Param('id') id: string, @Body() dto: CreateAccreditationDto) {
    const result = await this.accreditationsService.create({ ...dto, submissionId: id });
    if (!result.ok) {
      throw new BadRequestException(result.reason);
    }
    return { id: result.id, verdict: result.verdict };
  }

  @Get('accreditations/:id')
  @UseGuards(OptionalApiKeyGuard)
  async getAccreditation(@Param('id') id: string, @Req() req: RequestWithAccount) {
    const evidence = await this.evidenceService.getAccreditation(id, req.account?.id);
    if (!evidence) {
      throw new NotFoundException();
    }
    return evidence;
  }

  @Get('submissions/:id/accreditations')
  @UseGuards(OptionalApiKeyGuard)
  async listForSubmission(@Param('id') id: string, @Req() req: RequestWithAccount) {
    const evidence = await this.evidenceService.listForSubmission(id, req.account?.id);
    if (!evidence) {
      throw new NotFoundException();
    }
    return evidence;
  }
}
