import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { AccreditorsService } from './accreditors.service';
import { CreateAccreditorDto } from './dto/create-accreditor.dto';

@Controller('accreditors')
export class AccreditorsController {
  constructor(private readonly accreditorsService: AccreditorsService) {}

  // Intentionally no @UseGuards(...) here -- registration is unauthenticated by design, mirroring
  // AccountsController's POST /accounts exactly. Task 1.2 adds AccreditorApiKeyGuard only to the
  // signing-key sub-routes below.
  @Post()
  @HttpCode(201)
  async create(@Body() dto: CreateAccreditorDto) {
    const result = await this.accreditorsService.register(dto.name);
    return { accreditorId: result.accreditorId, apiKey: result.apiKey };
  }
}
