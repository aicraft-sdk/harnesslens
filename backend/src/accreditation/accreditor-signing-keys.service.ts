import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectRepository } from '@nestjs/typeorm';
import type { Repository } from 'typeorm';
import { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';

export interface RegisterAccreditorSigningKeyResult {
  keyId: string;
}

@Injectable()
export class AccreditorSigningKeysService {
  constructor(
    @InjectRepository(AccreditorSigningKey) private readonly accreditorSigningKeysRepo: Repository<AccreditorSigningKey>,
  ) {}

  async register(accreditorId: string, publicKey: string): Promise<RegisterAccreditorSigningKeyResult> {
    const keyId = randomUUID();
    await this.accreditorSigningKeysRepo.insert({ accreditorId, publicKey, keyId, revokedAt: null });
    return { keyId };
  }

  /**
   * Byte-identical pattern to SigningKeysService.revoke: a single scoped `WHERE keyId AND
   * accreditorId` update -- a `keyId` that genuinely doesn't exist and a `keyId` that belongs to a
   * different accreditor both produce the exact same `affected: 0` result, so the caller
   * (controller) can't distinguish them either.
   */
  async revoke(accreditorId: string, keyId: string): Promise<boolean> {
    const result = await this.accreditorSigningKeysRepo.update({ accreditorId, keyId }, { revokedAt: new Date() });
    return (result.affected ?? 0) > 0;
  }
}
