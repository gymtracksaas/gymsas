import { ForbiddenException } from '@nestjs/common';
import type { ExecutionContext } from '@nestjs/common';

import type { DatabaseService } from '../database/database.service.js';
import { PlatformAdminGuard } from './platform-admin.guard.js';
import type { PlatformAdminService } from './platform-admin.service.js';

function createGuard(eligible: boolean) {
  const isEligible = vi.fn().mockResolvedValue(eligible);
  const platformAdminService = { isEligible } as unknown as PlatformAdminService;
  const withIdentity = vi.fn((_id, work) => work({}));
  const databaseService = { withIdentity } as unknown as DatabaseService;
  const guard = new PlatformAdminGuard(databaseService, platformAdminService);
  const context = {
    switchToHttp: () => ({
      getRequest: () => ({ user: { id: 'verified-auth-user' } }),
    }),
  } as ExecutionContext;

  return { guard, context, isEligible, withIdentity };
}

describe('PlatformAdminGuard', () => {
  it('allows a currently eligible Platform Admin using the verified JWT identity', async () => {
    const { guard, context, isEligible, withIdentity } = createGuard(true);

    await expect(guard.canActivate(context)).resolves.toBe(true);
    expect(withIdentity).toHaveBeenCalledWith(
      'verified-auth-user',
      expect.any(Function),
    );
    expect(isEligible).toHaveBeenCalledWith({}, 'verified-auth-user');
  });

  it('denies a revoked Platform Admin with a still-valid authenticated identity', async () => {
    const { guard, context } = createGuard(false);

    await expect(guard.canActivate(context)).rejects.toBeInstanceOf(
      ForbiddenException,
    );
  });

  it('rejects a request without verified identity', async () => {
    const { guard } = createGuard(true);
    const context = {
      switchToHttp: () => ({ getRequest: () => ({}) }),
    } as ExecutionContext;

    await expect(guard.canActivate(context)).rejects.toThrow(
      'Not authenticated',
    );
  });
});
