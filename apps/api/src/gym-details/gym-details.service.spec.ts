import { describe, expect, it, vi } from 'vitest';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import type { DatabaseService } from '../database/database.service.js';
import { GymDetailsService } from './gym-details.service.js';

const ORG_ID = '11111111-1111-4111-8111-111111111111';
const OWNER: AuthenticatedUser = { id: '22222222-2222-4222-8222-222222222222', email: 'owner@gym.ma' };

function makeTx({
  membership,
  orgRow,
  updatedRow,
}: {
  membership: { role: string | null; customRoleId: string | null; organizationStatus: string; siteIds: string[]; permissionKeys: string[] } | null;
  orgRow?: Record<string, unknown>;
  updatedRow?: Record<string, unknown>;
}) {
  const executed: unknown[] = [];
  const tx = {
    execute: vi.fn(async (query: unknown) => {
      executed.push(query);
      return [{ authUserId: null, allowed: true, organizationStatus: 'active', sessionActive: true }];
    }),
    select: vi.fn(() => ({
      from: vi.fn(() => ({
        innerJoin: vi.fn(() => ({
          where: vi.fn(async () => (membership ? [membership] : [])),
        })),
        where: vi.fn(() => {
          const rows = orgRow ? [orgRow] : [];
          const result = Promise.resolve(rows) as Promise<unknown[]> & { for: () => Promise<unknown[]>; limit: () => Promise<unknown[]> };
          result.for = vi.fn(async () => rows);
          result.limit = vi.fn(async () => []);
          return result;
        }),
      })),
    })),
    update: vi.fn(() => ({
      set: vi.fn(() => ({
        where: vi.fn(() => ({
          returning: vi.fn(async () => (updatedRow ? [updatedRow] : [])),
        })),
      })),
    })),
  };
  const database = {
    withIdentity: vi.fn(async (_userId: unknown, work: (t: unknown) => Promise<unknown>, _iso?: unknown, _budget?: unknown, _lane?: unknown, bind?: (t: unknown, b: { authUserId: string }) => Promise<void>) => { if (bind) await bind(tx, { authUserId: String(_userId) }); return work(tx); }),
    withIdentityWrite: vi.fn(async (_userId: unknown, work: (t: unknown) => Promise<unknown>, bind?: (t: unknown, b: { authUserId: string }) => Promise<void>) => { if (bind) await bind(tx, { authUserId: String(_userId) }); return work(tx); }),
  } as unknown as DatabaseService;
  return { database, tx, executed };
}

describe('GymDetailsService', () => {
  it('returns gym details for the owner', async () => {
    const orgRow = {
      id: ORG_ID,
      name: 'Atlas Gym',
      phone: '+212612345678',
      email: 'contact@atlas.ma',
      address: '14 bd Zerktouni',
      logoVersion: null,
    };
    const { database } = makeTx({
      membership: { role: 'owner', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      orgRow,
    });
    const service = new GymDetailsService(database);
    const result = await service.get(OWNER, () => ORG_ID);
    expect(result).toEqual(orgRow);
  });

  it('refuses get for a manager', async () => {
    const { database } = makeTx({
      membership: { role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
    });
    const service = new GymDetailsService(database);
    await expect(service.get(OWNER, () => ORG_ID)).rejects.toThrow(CustomerDomainError);
  });

  it('refuses get for a user of another gym', async () => {
    const { database } = makeTx({ membership: null });
    const service = new GymDetailsService(database);
    await expect(service.get(OWNER, () => ORG_ID)).rejects.toThrow(CustomerDomainError);
  });

  it('updates details and writes a settings history line when the name changes', async () => {
    const before = {
      id: ORG_ID,
      name: 'Atlas Gym',
      phone: null,
      email: 'contact@atlas.ma',
      address: null,
      logoVersion: null,
    };
    const after = {
      ...before,
      name: 'Atlas Fitness',
      phone: '+212612345678',
      address: 'Casablanca',
    };
    const { database, executed } = makeTx({
      membership: { role: 'owner', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      orgRow: before,
      updatedRow: after,
    });
    const service = new GymDetailsService(database);
    const result = await service.update(OWNER, ORG_ID, {
      name: 'Atlas Fitness',
      phone: '06 12 34 56 78',
      address: 'Casablanca',
    });
    expect(result).toEqual(after);
    expect(executed.length).toBe(3);
  });

  it('does not write a name-change history line when only phone/address change', async () => {
    const before = {
      id: ORG_ID,
      name: 'Atlas Gym',
      phone: null,
      email: 'contact@atlas.ma',
      address: null,
      logoVersion: null,
    };
    const after = {
      ...before,
      phone: '+212612345678',
      address: 'Rabat',
    };
    const { database, executed } = makeTx({
      membership: { role: 'owner', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
      orgRow: before,
      updatedRow: after,
    });
    const service = new GymDetailsService(database);
    const result = await service.update(OWNER, ORG_ID, {
      name: 'Atlas Gym',
      phone: '0612345678',
      address: 'Rabat',
    });
    expect(result).toEqual(after);
    expect(executed.length).toBe(2);
  });

  it('returns FORBIDDEN before validating body for non-owners', async () => {
    const { database } = makeTx({
      membership: { role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
    });
    const service = new GymDetailsService(database);
    await expect(service.update(OWNER, ORG_ID, { name: '' })).rejects.toMatchObject({ status: 403 });
  });

  it('refuses update for a manager or custom role', async () => {
    const { database } = makeTx({
      membership: { role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [], permissionKeys: [] },
    });
    const service = new GymDetailsService(database);
    await expect(service.update(OWNER, ORG_ID, { name: 'Hack' })).rejects.toThrow(CustomerDomainError);
  });
});
