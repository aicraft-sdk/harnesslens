import { createHash } from 'node:crypto';
import { CanActivate, ExecutionContext, Injectable, UnauthorizedException } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { Accreditor } from '../entities/accreditor.entity';

interface RequestWithAccreditor {
  headers: Record<string, string | undefined>;
  accreditor?: Accreditor;
}

const BEARER_PREFIX = 'Bearer ';

/**
 * Guards accreditor-scoped write endpoints (signing-key registration/revocation) by hashing the
 * presented bearer token and matching it against `accreditors.api_key_hash` -- byte-for-byte
 * structurally identical to ApiKeyGuard, scoped to the Accreditor repository instead of Account.
 * Never reuses/extends ApiKeyGuard itself (ApiKeyGuard is hardcoded to @InjectRepository(Account)
 * and cannot authenticate against the separate `accreditors` table).
 */
@Injectable()
export class AccreditorApiKeyGuard implements CanActivate {
  constructor(@InjectRepository(Accreditor) private readonly accreditorsRepo: Repository<Accreditor>) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<RequestWithAccreditor>();
    const authHeader = request.headers?.authorization;
    if (!authHeader?.startsWith(BEARER_PREFIX)) {
      throw new UnauthorizedException('missing or malformed Authorization header');
    }

    const apiKey = authHeader.slice(BEARER_PREFIX.length);
    const apiKeyHash = createHash('sha256').update(apiKey).digest('hex');
    const accreditor = await this.accreditorsRepo.findOneBy({ apiKeyHash });
    if (!accreditor) {
      throw new UnauthorizedException('invalid API key');
    }

    request.accreditor = accreditor;
    return true;
  }
}
