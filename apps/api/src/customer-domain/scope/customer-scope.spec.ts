import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type {
  DatabaseService,
  DatabaseTransaction,
} from '../../database/database.service.js';
import { customers } from '../../database/schema/index.js';
import {
  assertCustomerPermission,
  customerPredicate,
  withCustomerRead,
  withCustomerWrite,
  type CustomerScope,
} from './customer-scope.js';

const org = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherOrg = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
const owner: CustomerScope = {
  organizationId: org,
  role: 'owner',
  siteIds: [],
  organizationStatus: 'active',
};
const manager: CustomerScope = { ...owner, role: 'manager', siteIds: [org] };

function harness(rows: unknown[][]) {
  const order: string[] = [];
  const queries: unknown[] = [];
  const where = vi.fn((query: unknown) => {
    order.push('read');
    queries.push(query);
    return Promise.resolve(rows.shift() ?? []);
  });
  const tx = {
    select: vi.fn(() => ({ from: vi.fn(() => ({ where })) })),
    execute: vi.fn(async () => {
      order.push('mutex');
    }),
  };
  const identity = vi.fn(
    async (
      _id: string,
      work: (transaction: DatabaseTransaction) => Promise<unknown>,
    ) => work(tx as unknown as DatabaseTransaction),
  );
  const database = {
    withIdentity: identity,
    withIdentityWrite: identity,
  } as unknown as DatabaseService;
  return { database, tx, order, queries, identity };
}
describe('live customer scope', () => {
  it('owners use only the explicitly selected organization in a dual-org identity', async () => {
    const h = harness([[{ id: org, role: 'owner' }], [{ status: 'active' }]]);
    await withCustomerRead(
      h.database,
      user,
      { organizationHeader: otherOrg, resource: 'members' },
      async (tx, scope) => {
        expect(tx).toBe(h.tx);
        expect(scope.organizationId).toBe(otherOrg);
        const query = new PgDialect().sqlToQuery(
          customerPredicate(scope, customers),
        );
        expect(query.params).toEqual([otherOrg]);
      },
    );
    expect(
      new PgDialect().sqlToQuery(
        h.queries[0] as ReturnType<typeof customerPredicate>,
      ).params,
    ).toEqual([otherOrg, user.id]);
  });
  it('denies platform admin without live staff membership', async () => {
    const h = harness([[]]);
    const work = vi.fn();
    await expect(
      withCustomerRead(
        h.database,
        user,
        { organizationHeader: org, resource: 'membership-plans' },
        work,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(work).not.toHaveBeenCalled();
  });
  it('locks before rereading authorization and status, then invokes write work', async () => {
    const h = harness([
      [{ id: org, role: 'manager' }],
      [{ status: 'active' }],
      [{ siteId: org }],
    ]);
    await withCustomerWrite(
      h.database,
      user,
      { organizationHeader: org, resource: 'members', siteId: org },
      async (tx, scope) => {
        expect(tx).toBe(h.tx);
        expect(scope.siteIds).toEqual([org]);
        h.order.push('mutation');
      },
    );
    expect(h.order).toEqual(['mutex', 'read', 'read', 'read', 'mutation']);
  });
  it.each(['suspended', 'provisioning'])(
    'rejects writes in %s organization',
    async (status) => {
      const h = harness([[{ id: org, role: 'owner' }], [{ status }]]);
      await expect(
        withCustomerWrite(
          h.database,
          user,
          { organizationHeader: org, resource: 'members' },
          vi.fn(),
        ),
      ).rejects.toMatchObject({ status: 409 });
    },
  );
  it('denies missing identity and malformed headers before DB access', async () => {
    const h = harness([]);
    await expect(
      withCustomerRead(
        h.database,
        undefined,
        { organizationHeader: org, resource: 'members' },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 401 });
    await expect(
      withCustomerRead(
        h.database,
        user,
        { organizationHeader: [org, org], resource: 'members' },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 400 });
    expect(h.identity).not.toHaveBeenCalled();
  });
  it('implements owner, manager, site and suspended read permissions', () => {
    expect(() =>
      assertCustomerPermission(owner, 'members', true, otherOrg),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, 'members', true, org),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, 'members', false, otherOrg),
    ).toThrow();
    expect(() =>
      assertCustomerPermission(manager, 'membership-plans', false),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, 'membership-plans', true),
    ).toThrow();
    expect(() =>
      assertCustomerPermission(
        { ...manager, organizationStatus: 'suspended' },
        'members',
        false,
        org,
      ),
    ).not.toThrow();
    // Staff administration (GYM-85) is Owner-only for reads and writes; a
    // Manager is denied before any site or lifecycle consideration.
    expect(() => assertCustomerPermission(owner, 'staff', false)).not.toThrow();
    expect(() => assertCustomerPermission(owner, 'staff', true)).not.toThrow();
    expect(() => assertCustomerPermission(manager, 'staff', false)).toThrow();
    expect(() => assertCustomerPermission(manager, 'staff', true)).toThrow();
    expect(() =>
      assertCustomerPermission(
        { ...manager, organizationStatus: 'suspended' },
        'staff',
        false,
      ),
    ).toThrow();
    const dialect = new PgDialect();
    expect(
      dialect.sqlToQuery(customerPredicate(manager, customers)).params,
    ).toEqual([org, org]);
    expect(
      dialect.sqlToQuery(
        customerPredicate({ ...manager, siteIds: [] }, customers),
      ).sql,
    ).toContain('false');
  });
});
