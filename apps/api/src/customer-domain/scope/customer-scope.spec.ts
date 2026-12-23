import { describe, expect, it, vi } from 'vitest';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';
import type {
  DatabaseService,
  DatabaseTransaction,
} from '../../database/database.service.js';
import { customers } from '../../database/schema/index.js';
import type { PermissionKey } from '../../authorization/permission-catalog.js';
import { RbacRolloutState } from '../../authorization/rbac-rollout.js';
import {
  assertCustomerCoGrant,
  assertCustomerPermission,
  customerPredicate,
  isCustomerPermissionEffective,
  withCustomerRead,
  withCustomerWrite,
  type CustomerScope,
} from './customer-scope.js';

const org = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const otherOrg = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const user = { id: 'cccccccc-cccc-4ccc-8ccc-cccccccccccc' };
const noPermissions: ReadonlySet<PermissionKey> = new Set<PermissionKey>();
const owner: CustomerScope = {
  organizationId: org,
  role: 'owner',
  siteIds: [],
  organizationStatus: 'active',
  permissions: noPermissions,
};
const manager: CustomerScope = { ...owner, role: 'manager', siteIds: [org] };

const customMember = (permissions: PermissionKey[]): CustomerScope => ({
  organizationId: org,
  role: 'custom',
  siteIds: [org],
  organizationStatus: 'active',
  permissions: new Set(permissions),
});

/** The canary is only reachable while its action is activated. */
const membersReadEnabled = new RbacRolloutState(['members.read']);
const membersReadPermissions: PermissionKey[] = ['members.read'];

const allowedGate = { authUserId: null, allowed: true, organizationStatus: null };
const revokedGate = {
  authUserId: user.id, generation: 1, state: 'revoked', organizationId: org,
  operationId: null, staffOperationId: null,
  issuedAt: new Date('2026-01-01T00:00:00Z'), expiresAt: new Date('2026-01-04T00:00:00Z'),
  invalidBefore: new Date('2026-01-01T00:00:00Z'), completedAt: null, revokedAt: new Date('2026-01-02T00:00:00Z'),
  mutationId: null, mutationKind: null, mutationStatus: null, mutationGeneration: null,
  allowed: false, organizationStatus: null,
};

function harness(rows: unknown[][], gateRow: Record<string, unknown> = allowedGate) {
  const order: string[] = [];
  const queries: unknown[] = [];
  const where = vi.fn((query: unknown) => {
    order.push('read');
    queries.push(query);
    return Promise.resolve(rows.shift() ?? []);
  });
  const tx = {
    select: vi.fn(() => ({
      from: vi.fn(() => ({ where, innerJoin: vi.fn(() => ({ where })) })),
    })),
    execute: vi.fn(async (query: SQL) => {
      if (new PgDialect().sqlToQuery(query).sql.includes('credential_gate_allows_business_access')) {
        order.push('gate');
        return [gateRow];
      }
      order.push('mutex');
      return [];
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
    const h = harness([[{ id: org, role: 'owner', customRoleId: null, organizationStatus: 'active' }]]);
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
  it.each([
    [{ resource: 'staff' }, 'permission_denied'],
    [{ resource: 'members', siteId: otherOrg }, 'site_denied'],
  ] as const)('classifies mandatory manager denials for %o', (operation, authFailure) => {
    expect(() => assertCustomerPermission(manager, operation, false)).toThrowError(
      expect.objectContaining({ authFailure, status: 403 }),
    );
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
    ).rejects.toMatchObject({ status: 403, authFailure: 'organization_denied' });
    expect(work).not.toHaveBeenCalled();
  });
  it('locks before rereading authorization and status, then invokes write work', async () => {
    const h = harness([
      [{ id: org, role: 'manager', customRoleId: null, organizationStatus: 'active', siteIds: [org] }],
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
    expect(h.order).toEqual(['gate', 'mutex', 'read', 'mutation']);
  });
  it.each(['suspended', 'provisioning'])(
    'rejects writes in %s organization',
    async (status) => {
      const h = harness([[{ id: org, role: 'owner', customRoleId: null, organizationStatus: status }]]);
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
  it('denies a missing identity before any DB access', async () => {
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
    expect(h.identity).toHaveBeenCalledOnce();
  });
  it('validates input after the gate and before the organization lock', async () => {
    const h = harness([
      [{ id: org, role: 'owner', customRoleId: null, organizationStatus: 'active' }],
    ]);
    const validate = vi.fn(() => {
      h.order.push('validate');
    });
    await withCustomerWrite(
      h.database,
      user,
      { organizationHeader: org, resource: 'members' },
      async () => {
        h.order.push('mutation');
      },
      validate,
    );
    expect(h.order).toEqual(['gate', 'validate', 'mutex', 'read', 'mutation']);
  });
  it('skips validation and business work when the gate denies', async () => {
    const h = harness([], revokedGate);
    const validate = vi.fn();
    const work = vi.fn();
    await expect(
      withCustomerWrite(
        h.database,
        user,
        { organizationHeader: org, resource: 'members' },
        work,
        validate,
      ),
    ).rejects.toMatchObject({ status: 403 });
    expect(validate).not.toHaveBeenCalled();
    expect(work).not.toHaveBeenCalled();
    expect(h.order).toEqual(['gate']);
  });
  it('answers an unreadable gate with 503 before validation', async () => {
    const identity = vi.fn(async () => {
      throw new Error('pool exhausted');
    });
    const database = { withIdentity: identity, withIdentityWrite: identity } as unknown as DatabaseService;
    const validate = vi.fn();
    await expect(
      withCustomerWrite(database, user, { organizationHeader: org, resource: 'members' }, vi.fn(), validate),
    ).rejects.toMatchObject({ status: 503 });
    expect(validate).not.toHaveBeenCalled();
  });
  it('resolves an input-derived site id only after validation', async () => {
    const h = harness([
      [{ id: org, role: 'owner', customRoleId: null, organizationStatus: 'active' }],
    ]);
    let parsed = false;
    await withCustomerWrite(
      h.database,
      user,
      { organizationHeader: org, resource: 'members', resolveSiteId: () => (parsed ? org : otherOrg) },
      async () => undefined,
      () => {
        parsed = true;
      },
    );
    expect(parsed).toBe(true);
    expect(h.order).toEqual(['gate', 'mutex', 'read']);
  });
  it('implements owner, manager, site and suspended read permissions', () => {
    expect(() =>
      assertCustomerPermission(owner, { resource: 'members', siteId: otherOrg }, true),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, { resource: 'members', siteId: org }, true),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, { resource: 'members', siteId: otherOrg }, false),
    ).toThrow();
    expect(() =>
      assertCustomerPermission(manager, { resource: 'membership-plans' }, false),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(manager, { resource: 'membership-plans' }, true),
    ).toThrow();
    expect(() =>
      assertCustomerPermission(
        { ...manager, organizationStatus: 'suspended' },
        { resource: 'members', siteId: org },
        false,
      ),
    ).not.toThrow();
    // Staff administration (GYM-85) is Owner-only for reads and writes; a
    // Manager is denied before any site or lifecycle consideration.
    expect(() => assertCustomerPermission(owner, { resource: 'staff' }, false)).not.toThrow();
    expect(() => assertCustomerPermission(owner, { resource: 'staff' }, true)).not.toThrow();
    expect(() => assertCustomerPermission(manager, { resource: 'staff' }, false)).toThrow();
    expect(() => assertCustomerPermission(manager, { resource: 'staff' }, true)).toThrow();
    expect(() =>
      assertCustomerPermission(
        { ...manager, organizationStatus: 'suspended' },
        { resource: 'staff' },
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

  it('resolves a custom role through its granted catalogue keys, never a role name', async () => {
    const h = harness([
      [{ id: 'm-custom', role: null, customRoleId: 'role-1', organizationStatus: 'active', permissionKeys: ['members.read', 'plans.update'], siteIds: [org] }],
    ]);
    await withCustomerRead(
      h.database,
      user,
      {
        organizationHeader: org,
        resource: 'members',
        permission: 'members.read',
        rbacRollout: membersReadEnabled,
      },
      async (_tx, scope) => {
        expect(scope.role).toBe('custom');
        // plans.update is Owner-locked, so it is dropped even if stored.
        expect([...scope.permissions]).toEqual(['members.read']);
        expect(scope.siteIds).toEqual([org]);
      },
    );
  });

  it('denies a contradictory membership that carries both role representations', async () => {
    const h = harness([
      [{ id: 'm-corrupt', role: 'manager', customRoleId: 'role-1', organizationStatus: 'active' }],
    ]);
    await expect(
      withCustomerRead(
        h.database,
        user,
        { organizationHeader: org, resource: 'members' },
        vi.fn(),
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('denies an unknown legacy role and a null role with no custom role', async () => {
    for (const role of ['superadmin', null]) {
      const h = harness([[{ id: 'm-x', role, customRoleId: null, organizationStatus: 'active' }]]);
      await expect(
        withCustomerRead(
          h.database,
          user,
          { organizationHeader: org, resource: 'members' },
          vi.fn(),
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
  });
});

describe('custom-role action authorization (the GYM-81 decision surface)', () => {
  it('allows the canary only when granted, activated and correctly scoped', () => {
    const scope = customMember(membersReadPermissions);
    expect(() =>
      assertCustomerPermission(
        scope,
        { resource: 'members', permission: 'members.read', siteId: org },
        false,
        membersReadEnabled,
      ),
    ).not.toThrow();
    // Unassigned site.
    expect(() =>
      assertCustomerPermission(
        scope,
        { resource: 'members', permission: 'members.read', siteId: otherOrg },
        false,
        membersReadEnabled,
      ),
    ).toThrow();
  });

  it('denies an absent grant, an undeclared action, an unknown action and a disabled rollout', () => {
    const granted: PermissionKey[] = ['members.read'];
    // Absent grant on the role.
    expect(() =>
      assertCustomerPermission(
        customMember([]),
        { resource: 'members', permission: 'members.read' },
        false,
        membersReadEnabled,
      ),
    ).toThrow();
    // Route declares no action permission -> unreachable for a custom role.
    expect(() =>
      assertCustomerPermission(
        customMember(granted),
        { resource: 'members' },
        false,
        membersReadEnabled,
      ),
    ).toThrow();
    // Unknown action key.
    expect(() =>
      assertCustomerPermission(
        customMember(granted),
        { resource: 'members', permission: 'members.destroy' as PermissionKey },
        false,
        membersReadEnabled,
      ),
    ).toThrow();
    // Owner-locked key is never grantable.
    expect(() =>
      assertCustomerPermission(
        customMember(['plans.update']),
        { resource: 'membership-plans', permission: 'plans.update' },
        true,
        new RbacRolloutState(['plans.update']),
      ),
    ).toThrow();
    // Disabled rollout state.
    expect(() =>
      assertCustomerPermission(
        customMember(granted),
        { resource: 'members', permission: 'members.read' },
        false,
        RbacRolloutState.disabled(),
      ),
    ).toThrow();
    // Default (omitted) rollout is the disabled state.
    expect(() =>
      assertCustomerPermission(
        customMember(granted),
        { resource: 'members', permission: 'members.read' },
        false,
      ),
    ).toThrow();
  });

  it('keeps custom roles out of protected and sibling domains', () => {
    const everything = customMember([
      'members.read',
      'members.create',
      'members.update',
      'plans.read',
      'memberships.read',
      'memberships.create',
      'memberships.update',
      'periods.read',
      'periods.generate',
      'payments.read',
    ]);
    // Staff administration stays Owner-only.
    expect(() =>
      assertCustomerPermission(
        everything,
        { resource: 'staff', permission: 'members.read' },
        false,
        membersReadEnabled,
      ),
    ).toThrow();
    // Sibling domains deny while their routes declare no permission.
    for (const resource of ['memberships', 'membership-plans'] as const) {
      expect(() =>
        assertCustomerPermission(
          everything,
          { resource },
          false,
          new RbacRolloutState(['members.read']),
        ),
      ).toThrow();
    }
  });

  it('lets a custom role read announcements only, never write them, and only while rollout is on', () => {
    const scope = customMember([]);
    expect(() =>
      assertCustomerPermission(scope, { resource: 'announcements' }, false, membersReadEnabled),
    ).not.toThrow();
    for (const [resource, write, rollout] of [
      ['announcements', false, RbacRolloutState.disabled()],
      ['announcements', true, membersReadEnabled],
      ['members', false, membersReadEnabled],
      ['memberships', false, membersReadEnabled],
      ['membership-plans', false, membersReadEnabled],
      ['membership-deadlines', false, membersReadEnabled],
      ['payments-summary', false, membersReadEnabled],
      ['sites', false, membersReadEnabled],
      ['staff', false, membersReadEnabled],
    ] as const) {
      expect(
        () => assertCustomerPermission(scope, { resource }, write, rollout),
        `${resource} write=${write}`,
      ).toThrowError(expect.objectContaining({ status: 403 }));
    }
  });

  it('requires an active organization for a custom-role write', () => {
    expect(() =>
      assertCustomerPermission(
        { ...customMember(['members.update']), organizationStatus: 'suspended' },
        { resource: 'members', permission: 'members.update', siteId: org },
        true,
        new RbacRolloutState(['members.update']),
      ),
    ).toThrowError(expect.objectContaining({ status: 409 }));
  });

  it('enforces the exact write action independently of the read grant', () => {
    const writesEnabled = new RbacRolloutState([
      'members.read',
      'members.create',
      'members.update',
    ]);
    // Granted + activated + correctly scoped: each action stands on its own.
    expect(() =>
      assertCustomerPermission(
        customMember(['members.create']),
        { resource: 'members', permission: 'members.create', siteId: org },
        true,
        writesEnabled,
      ),
    ).not.toThrow();
    expect(() =>
      assertCustomerPermission(
        customMember(['members.update']),
        { resource: 'members', permission: 'members.update' },
        true,
        writesEnabled,
      ),
    ).not.toThrow();
    // A read grant never authorizes a write.
    expect(() =>
      assertCustomerPermission(
        customMember(['members.read']),
        { resource: 'members', permission: 'members.create', siteId: org },
        true,
        writesEnabled,
      ),
    ).toThrow();
    expect(() =>
      assertCustomerPermission(
        customMember(['members.read']),
        { resource: 'members', permission: 'members.update' },
        true,
        writesEnabled,
      ),
    ).toThrow();
    // A write grant never authorizes a read.
    expect(() =>
      assertCustomerPermission(
        customMember(['members.create', 'members.update']),
        { resource: 'members', permission: 'members.read' },
        false,
        writesEnabled,
      ),
    ).toThrow();
    // Wrong site on create.
    expect(() =>
      assertCustomerPermission(
        customMember(['members.create']),
        { resource: 'members', permission: 'members.create', siteId: otherOrg },
        true,
        writesEnabled,
      ),
    ).toThrow();
    // Write action not activated in this deployment.
    expect(() =>
      assertCustomerPermission(
        customMember(['members.create']),
        { resource: 'members', permission: 'members.create', siteId: org },
        true,
        membersReadEnabled,
      ),
    ).toThrow();
    // A member write key declared against another resource denies.
    expect(() =>
      assertCustomerPermission(
        customMember(['memberships.create']),
        { resource: 'members', permission: 'memberships.create', siteId: org },
        true,
        new RbacRolloutState(['memberships.create']),
      ),
    ).toThrow();
  });

  it('requires the read co-grant alongside a write grant (write-without-read boundary)', async () => {
    const writesEnabled = new RbacRolloutState([
      'members.read',
      'members.create',
      'members.update',
    ]);
    const operation = {
      organizationHeader: org,
      resource: 'members' as const,
      permission: 'members.create' as const,
      alsoRequire: 'members.read' as const,
      siteId: org,
      rbacRollout: writesEnabled,
    };
    const grantRows = (keys: string[]) => [
      [{ id: 'm-custom', role: null, customRoleId: 'role-1', organizationStatus: 'active', permissionKeys: keys, siteIds: [org] }],
    ];
    // Write + read grants: the write proceeds.
    const granted = harness(grantRows(['members.create', 'members.read']));
    const work = vi.fn();
    await withCustomerWrite(granted.database, user, operation, work);
    expect(granted.order).toEqual(['gate', 'mutex', 'read']);
    expect(work).toHaveBeenCalledTimes(1);
    // Write grant without the read co-grant: denied before any write work.
    const writeOnly = harness(grantRows(['members.create']));
    const deniedWork = vi.fn();
    await expect(
      withCustomerWrite(writeOnly.database, user, operation, deniedWork),
    ).rejects.toMatchObject({ status: 403 });
    expect(deniedWork).not.toHaveBeenCalled();
    // Legacy Owner/Manager staff are unaffected by the co-requirement: the
    // legacy branch ignores catalogue keys.
    for (const role of ['owner', 'manager'] as const) {
      const legacy = harness([
        [{ id: 'm-legacy', role, customRoleId: null, organizationStatus: 'active', siteIds: role === 'owner' ? [] : [org] }],
      ]);
      const legacyWork = vi.fn();
      await withCustomerWrite(legacy.database, user, operation, legacyWork);
      expect(legacyWork).toHaveBeenCalledTimes(1);
    }
  });

  it('requires a cross-resource co-grant for a route that reads another resource', async () => {
    // A Membership write reads the Member and the Plan it references. Those
    // keys belong to their own resources, so they are declared as cross-resource
    // co-grants instead of loosening the resource check.
    const membershipActions = new RbacRolloutState([
      'memberships.read',
      'memberships.create',
      'members.read',
      'plans.read',
    ]);
    const operation = {
      organizationHeader: org,
      resource: 'memberships' as const,
      permission: 'memberships.create' as const,
      alsoRequire: 'memberships.read' as const,
      alsoRequireAcross: [
        { resource: 'members' as const, permission: 'members.read' as const },
        { resource: 'membership-plans' as const, permission: 'plans.read' as const },
      ],
      siteId: org,
      rbacRollout: membershipActions,
    };
    const grantRows = (keys: string[]) => [
      [{ id: 'm-custom', role: null, customRoleId: 'role-1', organizationStatus: 'active', permissionKeys: keys, siteIds: [org] }],
    ];
    // Every grant present: the write proceeds.
    const granted = harness(
      grantRows([
        'memberships.create',
        'memberships.read',
        'members.read',
        'plans.read',
      ]),
    );
    const work = vi.fn();
    await withCustomerWrite(granted.database, user, operation, work);
    expect(work).toHaveBeenCalledTimes(1);

    // A missing members.read co-grant denies before any write work.
    const withoutMembers = harness(
      grantRows(['memberships.create', 'memberships.read', 'plans.read']),
    );
    const deniedMembers = vi.fn();
    await expect(
      withCustomerWrite(withoutMembers.database, user, operation, deniedMembers),
    ).rejects.toMatchObject({ status: 403 });
    expect(deniedMembers).not.toHaveBeenCalled();

    // A missing plans.read co-grant denies as well.
    const withoutPlans = harness(
      grantRows(['memberships.create', 'memberships.read', 'members.read']),
    );
    const deniedPlans = vi.fn();
    await expect(
      withCustomerWrite(withoutPlans.database, user, operation, deniedPlans),
    ).rejects.toMatchObject({ status: 403 });
    expect(deniedPlans).not.toHaveBeenCalled();

    // A co-grant whose action is not activated in this deployment denies:
    // the co-grant follows the same rollout gate as the route's own action.
    const readOnlyDeployment = harness(
      grantRows([
        'memberships.create',
        'memberships.read',
        'members.read',
        'plans.read',
      ]),
    );
    await expect(
      withCustomerWrite(readOnlyDeployment.database, user, {
        ...operation,
        rbacRollout: new RbacRolloutState(['memberships.read', 'memberships.create']),
      }, vi.fn()),
    ).rejects.toMatchObject({ status: 403 });

    // Legacy Owner/Manager staff are unaffected by the cross-resource
    // co-grants: the legacy branch ignores catalogue keys.
    for (const role of ['owner', 'manager'] as const) {
      const legacy = harness([
        [{ id: 'm-legacy', role, customRoleId: null, organizationStatus: 'active', siteIds: role === 'owner' ? [] : [org] }],
      ]);
      const legacyWork = vi.fn();
      await withCustomerWrite(legacy.database, user, operation, legacyWork);
      expect(legacyWork).toHaveBeenCalledTimes(1);
    }
  });

  it('asserts a conditional cross-resource co-grant inside the route', () => {
    const plansReadEnabled = new RbacRolloutState(['plans.read']);
    const coGrant = {
      resource: 'membership-plans' as const,
      permission: 'plans.read' as const,
    };
    // Granted and activated: the dependent read is allowed.
    expect(() =>
      assertCustomerCoGrant(customMember(['plans.read']), coGrant, plansReadEnabled),
    ).not.toThrow();
    // The grant is missing: the dependent read is denied.
    expect(() =>
      assertCustomerCoGrant(customMember([]), coGrant, plansReadEnabled),
    ).toThrow();
    // The grant is stored but the action is not activated: still denied.
    expect(() =>
      assertCustomerCoGrant(customMember(['plans.read']), coGrant, RbacRolloutState.disabled()),
    ).toThrow();
    // Legacy staff are not affected by a co-grant at all.
    expect(() =>
      assertCustomerCoGrant(owner, coGrant, plansReadEnabled),
    ).not.toThrow();
    expect(() =>
      assertCustomerCoGrant(manager, coGrant, plansReadEnabled),
    ).not.toThrow();
  });

  it('answers an optional action the same way the mandatory gate does', () => {
    const membersRead = { resource: 'members' as const, permission: 'members.read' as const };

    // Granted on the role and activated: the action is effective.
    expect(isCustomerPermissionEffective(
      customMember(['members.read']), membersRead, membersReadEnabled,
    )).toBe(true);
    // Granted on the role but NOT activated: a stored grant is not an
    // effective permission, which is what the optional relation gate relies
    // on. The mandatory gate denies the same condition.
    expect(isCustomerPermissionEffective(
      customMember(['members.read']), membersRead, RbacRolloutState.disabled(),
    )).toBe(false);
    expect(() =>
      assertCustomerPermission(customMember(['members.read']), membersRead, false, RbacRolloutState.disabled()),
    ).toThrow();
    // Activated but not granted: not effective.
    expect(isCustomerPermissionEffective(
      customMember([]), membersRead, membersReadEnabled,
    )).toBe(false);
    // An action that does not belong to the resource is never effective.
    expect(isCustomerPermissionEffective(
      customMember(['members.read']),
      { resource: 'membership-plans', permission: 'members.read' },
      membersReadEnabled,
    )).toBe(false);
    // Legacy staff never consult the catalogue: the action is effective
    // exactly as the legacy behaviour always was.
    expect(isCustomerPermissionEffective(owner, membersRead, RbacRolloutState.disabled())).toBe(true);
    expect(isCustomerPermissionEffective(manager, membersRead, RbacRolloutState.disabled())).toBe(true);
  });
});
