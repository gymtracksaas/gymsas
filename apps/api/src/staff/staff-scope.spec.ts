import { describe, expect, it, vi } from 'vitest';
import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { DatabaseTransaction } from '../database/database.service.js';
import { bindStaffAdminScope, staffQuery } from './staff-scope.js';

const organizationId = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';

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
    ]) {
      expect(() => staffQuery(url)).toThrowError(
        expect.objectContaining({ status: 400 }),
      );
    }
  });

  it('binds the transaction-local organization for the reviewed RLS policies', async () => {
    const execute = vi.fn(async (_query: SQL) => [] as unknown[]);
    const tx = { execute } as unknown as DatabaseTransaction;
    await bindStaffAdminScope(tx, organizationId);
    expect(execute).toHaveBeenCalledTimes(1);
    const query = new PgDialect().sqlToQuery(execute.mock.calls[0]![0]);
    expect(query.sql).toContain(
      "set_config('gymtrack.staff_admin_organization_id'",
    );
    expect(query.sql).toContain('true');
    expect(query.params).toEqual([organizationId]);
  });
});
