import type { DatabaseTransaction } from '../database/database.service.js';
import type { CredentialGateService } from './credential-gate.service.js';
import { SessionActivityService } from './session-activity.service.js';

const user = { id: 'user-1', sessionId: '00000000-0000-4000-8000-000000000001' };

function serviceReturning(rows: unknown[]) {
  const execute = vi.fn(async () => rows);
  const withAllowedIdentityWrite = vi.fn(async (_user: unknown, work: (tx: DatabaseTransaction) => unknown) =>
    work({ execute } as unknown as DatabaseTransaction));
  const service = new SessionActivityService({ withAllowedIdentityWrite } as unknown as CredentialGateService);
  return { service, execute, withAllowedIdentityWrite };
}

describe('session activity renewal', () => {
  it('renews in one gated write and returns only the remaining times', async () => {
    const { service, execute, withAllowedIdentityWrite } = serviceReturning([
      { idleRemainingMs: 3_600_000, absoluteRemainingMs: 20_000_000, internal: 'hidden' },
    ]);
    await expect(service.renew(user)).resolves.toEqual({ idleRemainingMs: 3_600_000, absoluteRemainingMs: 20_000_000 });
    expect(withAllowedIdentityWrite).toHaveBeenCalledExactlyOnceWith(user, expect.any(Function));
    expect(execute).toHaveBeenCalledOnce();
  });

  it('refuses to renew an expired session', async () => {
    const { service } = serviceReturning([]);
    await expect(service.renew(user)).rejects.toMatchObject({ status: 401, response: { code: 'SESSION_INVALIDATED' } });
  });
});
