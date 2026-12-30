import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

import { staffRolePermissionKeys } from '../database/schema/index.js';
import {
  grantablePermissionKeys,
  isGrantablePermissionKey,
  isPermissionAllowedForResource,
  isPermissionKey,
  PERMISSION_CATALOG_VERSION,
  permissionCatalog,
  permissionKeys,
  resourcePermissions,
} from './permission-catalog.js';
import { implementedActions } from './implemented-actions.js';
import { rbacRolloutFromList, RbacRolloutState } from './rbac-rollout.js';

const migrationSql = readFileSync(
  new URL(
    '../../../../supabase/migrations/20261230213000_membership_price_changes.sql',
    import.meta.url,
  ),
  'utf8',
);

describe('versioned permission catalogue', () => {
  it('declares the 18 reviewed keys, 16 of them grantable', () => {
    expect(PERMISSION_CATALOG_VERSION).toBe(1);
    expect(permissionKeys).toHaveLength(18);
    expect(grantablePermissionKeys).toHaveLength(16);
    expect(permissionCatalog['plans.create'].grantable).toBe(false);
    expect(permissionCatalog['plans.update'].grantable).toBe(false);
  });

  it('keeps reversals and receiving ungrantable and binds collection site-scoped', () => {
    for (const key of permissionKeys) {
      expect(key).not.toMatch(/reversal|receive/i);
    }
    expect(permissionCatalog['payments.collect']).toEqual({
      grantable: true,
      boundary: 'site',
    });
    expect(permissionCatalog['payments.price.change']).toEqual({
      grantable: true,
      boundary: 'site',
    });
    expect(permissionCatalog['members.move']).toEqual({
      grantable: true,
      boundary: 'site',
    });
    expect(permissionCatalog['members.archive']).toEqual({
      grantable: true,
      boundary: 'site',
    });
    expect(permissionCatalog['payments.summary.read']).toEqual({
      grantable: true,
      boundary: 'site',
    });
    expect(permissionCatalog['closures.manage']).toEqual({
      grantable: true,
      boundary: 'site',
    });
  });

  it('admits only exact catalogue keys', () => {
    expect(isPermissionKey('members.read')).toBe(true);
    expect(isPermissionKey('members.destroy')).toBe(false);
    expect(isPermissionKey('toString')).toBe(false);
    expect(isPermissionKey(undefined)).toBe(false);
    expect(isGrantablePermissionKey('plans.update')).toBe(false);
    expect(isGrantablePermissionKey('plans.read')).toBe(true);
  });

  it('matches the SQL CHECK set and the Drizzle key list exactly', () => {
    // The database is the last line of defence: it must refuse to store any key
    // outside the grantable set, so a future application bug cannot widen a role.
    const match = migrationSql.match(
      /CONSTRAINT staff_role_permissions_key_check CHECK \(permission_key IN \(([\s\S]*?)\)\)/,
    );
    expect(match).not.toBeNull();
    const sqlKeys = [...match![1].matchAll(/'([a-z]+(?:\.[a-z]+)+)'/g)].map(
      (entry) => entry[1],
    );
    expect([...sqlKeys].sort()).toEqual([...grantablePermissionKeys].sort());
    expect([...staffRolePermissionKeys].sort()).toEqual(
      [...grantablePermissionKeys].sort(),
    );
    // No protected/ungrantable key appears in the SQL set.
    expect(sqlKeys).not.toContain('plans.create');
    expect(sqlKeys).not.toContain('plans.update');
  });

  it('binds each grantable key to exactly one resource and never to staff', () => {
    const assignments = new Map<string, string[]>();
    for (const [resource, keys] of Object.entries(resourcePermissions)) {
      for (const key of keys) {
        assignments.set(key, [...(assignments.get(key) ?? []), resource]);
      }
    }
    for (const key of grantablePermissionKeys) {
      expect(assignments.get(key)).toHaveLength(1);
    }
    // Nothing is grantable on the protected staff resource.
    expect(resourcePermissions.staff).toEqual([]);
    expect(isPermissionAllowedForResource('staff', 'members.read')).toBe(false);
    // A key cannot be declared against a resource it does not belong to.
    expect(isPermissionAllowedForResource('members', 'plans.read')).toBe(false);
    expect(isPermissionAllowedForResource('members', 'members.read')).toBe(true);
    // Financial routes share the existing memberships resource scope.
    expect(
      isPermissionAllowedForResource('memberships', 'payments.read'),
    ).toBe(true);
    expect(isPermissionAllowedForResource('unknown', 'members.read')).toBe(false);
  });
});

describe('custom-role rollout state', () => {
  it('defaults to fully disabled', () => {
    expect(RbacRolloutState.disabled().customRolesEnabled).toBe(false);
    expect(new RbacRolloutState().isActionEnabled('members.read')).toBe(false);
    expect(rbacRolloutFromList(undefined).enabled()).toEqual([]);
    expect(rbacRolloutFromList('').enabled()).toEqual([]);
  });

  it('enables only known keys and ignores typos instead of widening access', () => {
    const state = rbacRolloutFromList(' members.read , nonsense , members.destroy ');
    expect(state.enabled()).toEqual(['members.read']);
    expect(state.customRolesEnabled).toBe(true);
    expect(state.isActionEnabled('members.read')).toBe(true);
  });

  it('enables all implemented actions when wildcard (*) is configured', () => {
    const state = rbacRolloutFromList(' * ');
    expect(state.customRolesEnabled).toBe(true);
    expect(state.enabled()).toEqual([...implementedActions].sort((a, b) => a.localeCompare(b)));
    expect(state.isActionEnabled('payments.collect')).toBe(true);
    expect(state.isActionEnabled('payments.summary.read')).toBe(true);
  });
});
