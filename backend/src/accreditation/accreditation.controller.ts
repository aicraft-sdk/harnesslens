import { BadRequestException, Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { CreateAccreditationDto } from './dto/create-accreditation.dto';
import { AccreditationsService } from './accreditations.service';

// This controller owns both the write path (POST /submissions/:id/accreditations, created here in
// Task 2.1) and the read routes (GET /accreditations/:id, GET /submissions/:id/accreditations,
// added by Task 2.3) -- kept in one file since both surfaces share the `accreditations` resource.
@Controller()
export class AccreditationController {
  constructor(private readonly accreditationsService: AccreditationsService) {}

  @Post('submissions/:id/accreditations')
  @HttpCode(201)
  async create(@Param('id') id: string, @Body() dto: CreateAccreditationDto) {
    const result = await this.accreditationsService.create({ ...dto, submissionId: id });
    if (!result.ok) {
      throw new BadRequestException(result.reason);
    }
    return { id: result.id, verdict: result.verdict };
  }
}
