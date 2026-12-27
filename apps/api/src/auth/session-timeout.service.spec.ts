import { ServiceUnavailableException, UnauthorizedException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import type { DatabaseService } from '../database/database.service.js';
import { SessionTimeoutService } from './session-timeout.service.js';

describe('SessionTimeoutService', () => {
  it('records activity only for the signed session ID', async () => {
    const execute = vi.fn().mockResolvedValue([{ active: true }]);
    const withIdentityWrite = vi.fn(async (_userId: string, work: (tx: unknown) => Promise<boolean>) =>
      work({ execute } as never));
    const service = new SessionTimeoutService({ withIdentityWrite } as unknown as DatabaseService);

    await expect(service.recordProtectedRequest({ id: 'user-1', sessionId: 'session-1' })).resolves.toBeUndefined();
    expect(withIdentityWrite).toHaveBeenCalledWith('user-1', expect.any(Function));
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('fails closed for a missing or expired session ID', async () => {
    const withIdentityWrite = vi.fn(async (_userId: string, work: (tx: unknown) => Promise<boolean>) =>
      work({ execute: async () => [{ active: false }] } as never));
    const service = new SessionTimeoutService({ withIdentityWrite } as unknown as DatabaseService);

    await expect(service.recordProtectedRequest({ id: 'user-1' })).rejects.toBeInstanceOf(UnauthorizedException);
    await expect(service.recordProtectedRequest({ id: 'user-1', sessionId: 'session-1' }))
      .rejects.toMatchObject({ response: { code: 'SESSION_INVALIDATED' } });
    expect(withIdentityWrite).toHaveBeenCalledTimes(1);
  });

  it('fails closed when session state cannot be read', async () => {
    const service = new SessionTimeoutService({
      withIdentityWrite: async () => { throw new Error('database unavailable'); },
    } as unknown as DatabaseService);

    await expect(service.recordProtectedRequest({ id: 'user-1', sessionId: 'session-1' }))
      .rejects.toBeInstanceOf(ServiceUnavailableException);
  });
});
