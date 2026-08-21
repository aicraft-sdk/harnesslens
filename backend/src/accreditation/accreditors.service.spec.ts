import { describe, it, expect, vi } from 'vitest';
import { ConflictException } from '@nestjs/common';
import { QueryFailedError, type Repository } from 'typeorm';
import { AccreditorsService } from './accreditors.service';
import type { Accreditor } from './entities/accreditor.entity';

describe('AccreditorsService.register', () => {
  it('returns a raw apiKey that is never findable verbatim in the persisted row', async () => {
    const insert = vi.fn().mockResolvedValue({ identifiers: [{ id: 'accreditor-1' }] });
    const accreditorsRepo = { insert } as unknown as Repository<Accreditor>;
    const service = new AccreditorsService(accreditorsRepo);

    const result = await service.register('nist-labs');

    expect(result.accreditorId).toBe('accreditor-1');
    expect(result.apiKey).toEqual(expect.any(String));
    expect(insert).toHaveBeenCalledTimes(1);
    const insertedRow = insert.mock.calls[0][0] as { name: string; apiKeyHash: string };
    expect(insertedRow.name).toBe('nist-labs');
    expect(insertedRow.apiKeyHash).not.toBe(result.apiKey);
    expect(insertedRow.apiKeyHash).toHaveLength(64); // sha256 hex
  });

  it('throws ConflictException when registering with a name that already exists (unique violation)', async () => {
    const driverError = Object.assign(new Error('duplicate key'), { code: '23505' });
    const insert = vi.fn().mockRejectedValue(new QueryFailedError('INSERT INTO accreditors...', [], driverError));
    const accreditorsRepo = { insert } as unknown as Repository<Accreditor>;
    const service = new AccreditorsService(accreditorsRepo);

    await expect(service.register('nist-labs')).rejects.toBeInstanceOf(ConflictException);
  });
});
