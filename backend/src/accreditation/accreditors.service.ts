import { createHash, randomBytes } from 'node:crypto';
import { ConflictException, Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import { QueryFailedError, type Repository } from 'typeorm';
import { Accreditor } from './entities/accreditor.entity';

export interface RegisterAccreditorResult {
  accreditorId: string;
  apiKey: string;
}

const UNIQUE_VIOLATION = '23505';

@Injectable()
export class AccreditorsService {
  constructor(@InjectRepository(Accreditor) private readonly accreditorsRepo: Repository<Accreditor>) {}

  /**
   * Mirrors AccountsService.register exactly: issues a raw API key returned exactly once in the
   * response -- only its SHA-256 hash is ever persisted (`accreditors.api_key_hash`).
   */
  async register(name: string): Promise<RegisterAccreditorResult> {
    const apiKey = randomBytes(32).toString('base64url');
    const apiKeyHash = createHash('sha256').update(apiKey).digest('hex');

    try {
      const insertResult = await this.accreditorsRepo.insert({ name, apiKeyHash });
      const accreditorId = insertResult.identifiers[0]?.id as string;
      return { accreditorId, apiKey };
    } catch (error) {
      if (error instanceof QueryFailedError && (error as unknown as { code?: string }).code === UNIQUE_VIOLATION) {
        throw new ConflictException(`accreditor with name "${name}" already exists`);
      }
      throw error;
    }
  }
}
