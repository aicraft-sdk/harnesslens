import { describe, it, expect, vi } from 'vitest';
import type { ExecutionContext } from '@nestjs/common';
import { UnauthorizedException } from '@nestjs/common';
import type { Repository } from 'typeorm';
import { AccreditorApiKeyGuard } from './accreditor-api-key.guard';
import type { Accreditor } from '../entities/accreditor.entity';

function buildContext(authHeader: string | undefined) {
  const request: { headers: Record<string, string>; accreditor?: Accreditor } = {
    headers: authHeader ? { authorization: authHeader } : {},
  };
  const context = {
    switchToHttp: () => ({ getRequest: () => request }),
  } as unknown as ExecutionContext;
  return { context, request };
}

describe('AccreditorApiKeyGuard', () => {
  it('rejects a request with no Authorization header', async () => {
    const findOneBy = vi.fn();
    const accreditorsRepo = { findOneBy } as unknown as Repository<Accreditor>;
    const guard = new AccreditorApiKeyGuard(accreditorsRepo);
    const { context } = buildContext(undefined);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findOneBy).not.toHaveBeenCalled();
  });

  it('rejects a request whose bearer token does not match any stored hash', async () => {
    const findOneBy = vi.fn().mockResolvedValue(null);
    const accreditorsRepo = { findOneBy } as unknown as Repository<Accreditor>;
    const guard = new AccreditorApiKeyGuard(accreditorsRepo);
    const { context } = buildContext('Bearer not-a-real-key');

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(UnauthorizedException);
    expect(findOneBy).toHaveBeenCalledWith({ apiKeyHash: expect.any(String) });
  });

  it('attaches the resolved accreditor to the request when the key matches', async () => {
    const accreditor = { id: 'accreditor-1', name: 'nist-labs' } as Accreditor;
    const findOneBy = vi.fn().mockResolvedValue(accreditor);
    const accreditorsRepo = { findOneBy } as unknown as Repository<Accreditor>;
    const guard = new AccreditorApiKeyGuard(accreditorsRepo);
    const { context, request } = buildContext('Bearer real-key');

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(request.accreditor).toBe(accreditor);
  });
});
