import { describe, it, expect, vi } from 'vitest';
import type { Repository } from 'typeorm';
import { AccreditorSigningKeysService } from './accreditor-signing-keys.service';
import type { AccreditorSigningKey } from './entities/accreditor-signing-key.entity';

describe('AccreditorSigningKeysService', () => {
  it('register() inserts a key scoped to the given accreditorId and returns a keyId', async () => {
    const insert = vi.fn().mockResolvedValue({ identifiers: [{ id: 'row-1' }] });
    const repo = { insert } as unknown as Repository<AccreditorSigningKey>;
    const service = new AccreditorSigningKeysService(repo);

    const result = await service.register('accreditor-1', 'base64publickey==');

    expect(result.keyId).toEqual(expect.any(String));
    expect(insert).toHaveBeenCalledWith({
      accreditorId: 'accreditor-1',
      publicKey: 'base64publickey==',
      keyId: result.keyId,
      revokedAt: null,
    });
  });

  it('revoke() returns false (affected: 0) both for a nonexistent keyId and for a keyId belonging to a different accreditorId -- indistinguishable', async () => {
    const update = vi.fn().mockResolvedValue({ affected: 0 });
    const repo = { update } as unknown as Repository<AccreditorSigningKey>;
    const service = new AccreditorSigningKeysService(repo);

    const revoked = await service.revoke('wrong-accreditor', 'some-key-id');

    expect(revoked).toBe(false);
    expect(update).toHaveBeenCalledWith(
      { accreditorId: 'wrong-accreditor', keyId: 'some-key-id' },
      { revokedAt: expect.any(Date) },
    );
  });

  it('revoke() returns true (affected: 1) when the keyId belongs to the given accreditorId', async () => {
    const update = vi.fn().mockResolvedValue({ affected: 1 });
    const repo = { update } as unknown as Repository<AccreditorSigningKey>;
    const service = new AccreditorSigningKeysService(repo);

    const revoked = await service.revoke('accreditor-1', 'some-key-id');

    expect(revoked).toBe(true);
  });
});
