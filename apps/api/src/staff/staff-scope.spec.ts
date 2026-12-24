import { describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { DatabaseTransaction } from '../database/database.service.js';
import type { CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bindStaffAdminScope, staffQuery } from './staff-scope.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

const ownerScope: CustomerScope = {
  organizationId,
  role: 'owner',
  siteIds: [],
  organizationStatus: 'active',
  permissions: new Set(),
};

describe('owner staff administration scope', () => {
  it('defaults and bounds pagination and rejects unknown or repeated parameters', () => {
    expect(staffQuery('/staff')).toEqual({ limit: 25, offset: 0 });
    expect(staffQuery('/staff?limit=1&offset=100000')).toEqual({
      limit: 1,
      offset: 100000,
    });
    for (const url of [
      '/staff?limit=0',
      '/staff?limit=101',
      '/staff?offset=-1',
      '/staff?offset=100001',
      '/staff?limit=1&limit=2',
      '/staff?unknown=1',
      '/staff?excludeOwner=',
      '/staff?excludeOwner=1',
      '/staff?excludeOwner=TRUE',
      '/staff?excludeOwner=true&excludeOwner=true',
      '/staff?activeOnly=',
      '/staff?activeOnly=1',
      '/staff?activeOnly=true&activeOnly=true',
    ]) {
      expect(() => staffQuery(url)).toThrowError(
        expect.objectContaining({ status: 400 }),
      );
    }
  });

  it('leaves the Owner out only when the caller asks for it', () => {
    expect(staffQuery('/staff').excludeOwner).toBeUndefined();
    expect(staffQuery('/staff?excludeOwner=false').excludeOwner).toBe(false);
    expect(staffQuery('/staff?excludeOwner=true&limit=25')).toEqual({ limit: 25, offset: 0, excludeOwner: true });
  });

  it('leaves deactivated people out only when the caller asks for it', () => {
    expect(staffQuery('/staff').activeOnly).toBeUndefined();
    expect(staffQuery('/staff?activeOnly=false').activeOnly).toBe(false);
    expect(staffQuery('/staff?activeOnly=true&excludeOwner=true')).toEqual({
      limit: 25, offset: 0, excludeOwner: true, activeOnly: true,
    });
  });

  it('binds the transaction-local organization for the reviewed RLS policies', async () => {
    const execute = vi.fn(async (_query: SQL) => [] as unknown[]);
    const tx = { execute } as unknown as DatabaseTransaction;
    await bindStaffAdminScope(tx, ownerScope);
    expect(execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain(
      "set_config('gymtrack.staff_admin_organization_id'",
    );
    expect(query.sql).toContain('true');
    expect(query.params).toEqual([organizationId]);
  });

  it('sets the section statement limit in the same transaction-local statement', async () => {
    const execute = vi.fn(async (_query: SQL) => [] as unknown[]);
    const tx = { execute } as unknown as DatabaseTransaction;
    await bindStaffAdminScope(tx, ownerScope, 5_000);
    expect(execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql.replace(/\s+/g, ' ')).toBe(
      "SELECT set_config('gymtrack.staff_admin_organization_id', $1, true), set_config('statement_timeout', '5000ms', true)",
    );
    expect(query.params).toEqual([organizationId]);
    await expect(bindStaffAdminScope(tx, ownerScope, 0)).rejects.toBeInstanceOf(RangeError);
    expect(execute).toHaveBeenCalledTimes(1);
  });

  it('refuses to bind the privileged scope for a non-Owner resolution', async () => {
    // The database policies authorize on the setting alone, so the single place
    // that writes it must never accept a Manager scope (GYM-85 review).
    const execute = vi.fn(async (_query: SQL) => [] as unknown[]);
    const tx = { execute } as unknown as DatabaseTransaction;
    await expect(
      bindStaffAdminScope(tx, { ...ownerScope, role: 'manager' }),
    ).rejects.toMatchObject({ status: 403 });
    expect(execute).not.toHaveBeenCalled();
  });
});
