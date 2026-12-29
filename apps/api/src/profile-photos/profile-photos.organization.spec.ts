import { describe, expect, it, vi } from 'vitest';
import type { Request } from 'express';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import type { DatabaseService } from '../database/database.service.js';
import type { ProfilePhotoStorageService } from './profile-photo-storage.service.js';
import { ProfilePhotosService } from './profile-photos.service.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const LOGO_VERSION = '33333333-3333-4333-8333-333333333333';
const USER: AuthenticatedUser = { id: '22222222-2222-4222-8222-222222222222', email: 'user@gym.ma' };

function makeMocks({
  membership,
  logoVersion,
}: {
  membership: { role: string | null; customRoleId: string | null; organizationStatus: string; siteIds: string[]; permissionKeys: string[] } | null;
  logoVersion: string | null;
}) {
  let updatedVersion: string | null | undefined;
  const tx = {
    execute: vi.fn(async () => [{ authUserId: null, allowed: true, organizationStatus: 'active', sessionActive: true }]),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          where: vi.fn(async () => (membership ? [membership] : [])),
        })),
        where: vi.fn(() => {
          const rows = [{ version: logoVersion }];
          const result = Promise.resolve(rows) as Promise<unknown[]> & { for: () => Promise<unknown[]>; limit: () => Promise<unknown[]> };
          result.for = vi.fn(async () => rows);
          result.limit = vi.fn(async () => []);
          return result;
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn((values: { logoVersion?: string | null }) => {
        updatedVersion = values.logoVersion;
        return { where: vi.fn(async () => []) };
      }),
    })),
  };
  const database = {
    withIdentity: vi.fn(async (_userId: unknown, work: (t: unknown) => Promise<unknown>, _iso?: unknown, _budget?: unknown, _lane?: unknown, bind?: (t: unknown, b: { authUserId: string }) => Promise<void>) => { if (bind) await bind(tx, { authUserId: String(_userId) }); return work(tx); }),
    withIdentityWrite: vi.fn(async (_userId: unknown, work: (t: unknown) => Promise<unknown>, bind?: (t: unknown, b: { authUserId: string }) => Promise<void>) => { if (bind) await bind(tx, { authUserId: String(_userId) }); return work(tx); }),
  } as unknown as DatabaseService;
  const storage = {
    read: vi.fn(async () => Buffer.from('webp-bytes')),
    write: vi.fn(async () => undefined),
    remove: vi.fn(async () => undefined),
  } as unknown as ProfilePhotoStorageService;
  return { database, storage, getUpdatedVersion: () => updatedVersion };
}

describe('ProfilePhotosService organization logo', () => {
  it('allows any staff member of the gym to read the logo', async () => {
    const { database, storage } = makeMocks({
      membership: { role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      logoVersion: LOGO_VERSION,
    });
    const service = new ProfilePhotosService(database, storage, RbacRolloutState.disabled());
    const result = await service.readOrganization(USER, ORG_ID, undefined);
    expect(result.version).toBe(LOGO_VERSION);
    expect(result.bytes?.toString()).toBe('webp-bytes');
    expect(storage.read).toHaveBeenCalledWith({ prefix: `organizations/${ORG_ID}`, version: LOGO_VERSION });
  });

  it('refuses logo read for a user of another gym', async () => {
    const { database, storage } = makeMocks({
      membership: null,
      logoVersion: LOGO_VERSION,
    });
    const service = new ProfilePhotosService(database, storage, RbacRolloutState.disabled());
    await expect(service.readOrganization(USER, ORG_ID, undefined)).rejects.toThrow(CustomerDomainError);
    expect(storage.read).not.toHaveBeenCalled();
  });

  it('allows the owner to remove the logo and deletes the stored file', async () => {
    const { database, storage, getUpdatedVersion } = makeMocks({
      membership: { role: 'owner', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      logoVersion: LOGO_VERSION,
    });
    const service = new ProfilePhotosService(database, storage, RbacRolloutState.disabled());
    await service.removeOrganization(USER, ORG_ID);
    expect(storage.remove).toHaveBeenCalledWith({ prefix: `organizations/${ORG_ID}`, version: LOGO_VERSION });
    expect(getUpdatedVersion()).toBeNull();
  });

  it('refuses logo upload and removal for a manager', async () => {
    const { database, storage } = makeMocks({
      membership: { role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      logoVersion: LOGO_VERSION,
    });
    const service = new ProfilePhotosService(database, storage, RbacRolloutState.disabled());
    const fakeReq = { headers: { 'content-type': 'image/png' }, [Symbol.asyncIterator]: async function* () {} } as unknown as Request;
    await expect(service.writeOrganization(USER, ORG_ID, fakeReq)).rejects.toThrow(CustomerDomainError);
    await expect(service.removeOrganization(USER, ORG_ID)).rejects.toThrow(CustomerDomainError);
    expect(storage.write).not.toHaveBeenCalled();
    expect(storage.remove).not.toHaveBeenCalled();
  });
});
