import {
  Body,
  Controller,
  Delete,
  ForbiddenException,
  HttpCode,
  NotFoundException,
  Param,
  Post,
  Req,
  UseGuards,
} from '@nestjs/common';
import { AccreditorApiKeyGuard } from './auth/accreditor-api-key.guard';
import type { Accreditor } from './entities/accreditor.entity';
import { AccreditorsService } from './accreditors.service';
import { AccreditorSigningKeysService } from './accreditor-signing-keys.service';
import { CreateAccreditorDto } from './dto/create-accreditor.dto';
import { RegisterAccreditorSigningKeyDto } from './dto/register-accreditor-signing-key.dto';

interface RequestWithAccreditor {
  accreditor?: Accreditor;
}

@Controller('accreditors')
export class AccreditorsController {
  constructor(
    private readonly accreditorsService: AccreditorsService,
    private readonly accreditorSigningKeysService: AccreditorSigningKeysService,
  ) {}

  // Intentionally no @UseGuards(...) here -- registration is unauthenticated by design, mirroring
  // AccountsController's POST /accounts exactly. @UseGuards(AccreditorApiKeyGuard) below is applied
  // at the method level only, to the signing-key sub-routes.
  @Post()
  @HttpCode(201)
  async create(@Body() dto: CreateAccreditorDto) {
    const result = await this.accreditorsService.register(dto.name);
    return { accreditorId: result.accreditorId, apiKey: result.apiKey };
  }

  @Post(':accreditorId/signing-keys')
  @HttpCode(201)
  @UseGuards(AccreditorApiKeyGuard)
  async createSigningKey(
    @Param('accreditorId') accreditorId: string,
    @Body() dto: RegisterAccreditorSigningKeyDto,
    @Req() req: RequestWithAccreditor,
  ) {
    // Tenant-isolation check, same pattern as SigningKeysController -- the authenticated
    // accreditor (attached by AccreditorApiKeyGuard) must match the :accreditorId route param.
    if (req.accreditor?.id !== accreditorId) {
      throw new ForbiddenException('accreditorId does not match the authenticated accreditor');
    }
    return this.accreditorSigningKeysService.register(accreditorId, dto.publicKey);
  }

  @Delete(':accreditorId/signing-keys/:keyId')
  @HttpCode(204)
  @UseGuards(AccreditorApiKeyGuard)
  async revokeSigningKey(
    @Param('accreditorId') accreditorId: string,
    @Param('keyId') keyId: string,
    @Req() req: RequestWithAccreditor,
  ): Promise<void> {
    // Same tenant-isolation check as registration above.
    if (req.accreditor?.id !== accreditorId) {
      throw new ForbiddenException('accreditorId does not match the authenticated accreditor');
    }
    // A `keyId` that exists but belongs to a different accreditor must be indistinguishable from a
    // `keyId` that never existed at all -- 404 either way.
    const revoked = await this.accreditorSigningKeysService.revoke(accreditorId, keyId);
    if (!revoked) {
      throw new NotFoundException();
    }
  }
}
