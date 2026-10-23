import { describe, expect, it } from 'vitest';

import {
  implementedActions,
  isImplementedAction,
} from '../authorization/implemented-actions.js';
import {
  grantablePermissionKeys,
  permissionCatalog,
  permissionKeys,
} from '../authorization/permission-catalog.js';
import {
  permissionGroupLabel,
  permissionGroups,
  permissionMetadataFor,
  permissionMetadataKeys,
} from './permission-metadata.js';
import {
  createStaffRole,
  MAX_STAFF_ROLE_NAME_LENGTH,
  RESERVED_STAFF_ROLE_NAMES,
  staffRoleName,
  staffRolePermissionKeys,
  staffRoleQuery,
  editStaffRolePermissions,
  confirmStaffRoleEdit,
} from './staff-roles.validation.js';

const validationError = { status: 400 };

describe('staff role name validation (GYM-82)', () => {
  it('trims the name and keeps it within the database column length', () => {
    expect(staffRoleName('  Front desk  ')).toBe('Front desk');
    expect(staffRoleName('x'.repeat(MAX_STAFF_ROLE_NAME_LENGTH))).toHaveLength(
      MAX_STAFF_ROLE_NAME_LENGTH,
    );
    expect(() => staffRoleName('x'.repeat(MAX_STAFF_ROLE_NAME_LENGTH + 1))).toThrowError(
      expect.objectContaining(validationError),
    );
  });

  it('rejects a blank name', () => {
    for (const value of ['', '   ', '\t\n']) {
      expect(() => staffRoleName(value)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });

  it('rejects the SQL-reserved names case-insensitively and after trimming', () => {
    for (const reserved of RESERVED_STAFF_ROLE_NAMES) {
      for (const value of [reserved, reserved.toUpperCase(), ` ${reserved} `]) {
        expect(() => staffRoleName(value)).toThrowError(
          expect.objectContaining(validationError),
        );
      }
    }
    // A name that merely contains a reserved word is a normal name.
    expect(staffRoleName('Owner desk')).toBe('Owner desk');
    expect(staffRoleName('platform_admin helper')).toBe('platform_admin helper');
  });

  it('rejects a non-string name', () => {
    for (const value of [undefined, null, 12, {}, ['Front desk']]) {
      expect(() => staffRoleName(value)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });
});

describe('staff role permission validation (GYM-82)', () => {
  it('accepts the default-deny role with no permission at all', () => {
    expect(staffRolePermissionKeys([])).toEqual([]);
  });

  it('accepts the implemented, grantable keys and returns them sorted', () => {
    expect(staffRolePermissionKeys(['plans.read', 'members.read'])).toEqual([
      'members.read',
      'plans.read',
    ]);
  });

  it('rejects unknown keys', () => {
    for (const value of [
      ['members.destroy'],
      ['members.read '],
      ['MEMBERS.READ'],
      ['cash.collect'],
      ['roles.manage'],
    ]) {
      expect(() => staffRolePermissionKeys(value)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });

  it('rejects protected, non-grantable keys', () => {
    for (const value of [['plans.create'], ['plans.update']]) {
      expect(() => staffRolePermissionKeys(value)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });

  it('rejects a grantable key that no implemented route binds yet', () => {
    // The set is derived from the implemented-action registry instead of being
    // spelled out here, so the assertion stays true when a domain binding
    // lands and the registry grows.
    //
    // Since GYM-93 every grantable catalogue action has a bound route, so the
    // set is empty and this branch is currently unreachable through the
    // catalogue. It is not deleted: the next catalogue action that lands
    // without a route re-populates the set, and the rejection must still hold.
    const unimplemented = grantablePermissionKeys.filter(
      (key) => !isImplementedAction(key),
    );
    for (const key of unimplemented) {
      expect(() => staffRolePermissionKeys([key])).toThrowError(
        expect.objectContaining(validationError),
      );
    }
    expect(unimplemented).toEqual([]);
    // Every grantable action is therefore storable today.
    for (const key of grantablePermissionKeys) {
      expect(() => staffRolePermissionKeys([key])).not.toThrow();
    }
  });

  it('rejects duplicate keys', () => {
    expect(() => staffRolePermissionKeys(['members.read', 'members.read'])).toThrowError(
      expect.objectContaining(validationError),
    );
  });

  it('rejects a non-array or a non-string entry', () => {
    for (const value of ['members.read', { 0: 'members.read' }, [null], [7]]) {
      expect(() => staffRolePermissionKeys(value)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });
});

describe('staff role request body (GYM-82)', () => {
  it('accepts exactly {name, permissions}', () => {
    expect(createStaffRole({ name: 'Front desk', permissions: [] })).toEqual({
      name: 'Front desk',
      permissions: [],
    });
  });

  it('rejects unknown body fields, including privileged ones', () => {
    for (const body of [
      { name: 'Front desk', permissions: [], id: 'x' },
      { name: 'Front desk', permissions: [], organizationId: 'x' },
      { name: 'Front desk', permissions: [], catalogVersion: 2 },
      { name: 'Front desk', permissions: [], createdAt: '2026-01-01T00:00:00Z' },
      { name: 'Front desk', permissions: [], template: 'manager' },
    ]) {
      expect(() => createStaffRole(body)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });

  it('rejects a missing name or permissions, and a non-object body', () => {
    for (const body of [
      { permissions: [] },
      { name: 'Front desk' },
      {},
      [],
      'Front desk',
      null,
      undefined,
    ]) {
      expect(() => createStaffRole(body)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });
});

describe('staff role list pagination (GYM-82)', () => {
  it('defaults and bounds the page and rejects unknown or repeated parameters', () => {
    expect(staffRoleQuery('/staff-roles')).toEqual({ limit: 25, offset: 0 });
    expect(staffRoleQuery('/staff-roles?limit=1&offset=100000')).toEqual({
      limit: 1,
      offset: 100000,
    });
    for (const url of [
      '/staff-roles?limit=0',
      '/staff-roles?limit=101',
      '/staff-roles?offset=-1',
      '/staff-roles?limit=1&limit=2',
      '/staff-roles?unknown=1',
    ]) {
      expect(() => staffRoleQuery(url)).toThrowError(
        expect.objectContaining(validationError),
      );
    }
  });
});

describe('staff role edit request validation (GYM-84)', () => {
  it('accepts exact permission sets including empty default-deny', () => {
    expect(editStaffRolePermissions({ permissions: [] })).toEqual([]);
    expect(editStaffRolePermissions({ permissions: ['members.read'] })).toEqual(['members.read']);
  });

  it('rejects extra fields, unknown/protected grants and malformed confirmation intents', () => {
    for (const value of [
      { permissions: [], organizationId: 'forged' },
      { permissions: ['not.a.permission'] },
      { permissions: ['plans.create'] },
    ]) expect(() => editStaffRolePermissions(value)).toThrowError(expect.objectContaining(validationError));
    expect(confirmStaffRoleEdit({ intent: '1e190f76-71cb-4bd3-8ee2-d81be7f5a508' })).toBe('1e190f76-71cb-4bd3-8ee2-d81be7f5a508');
    for (const value of [{ intent: 'forged' }, { intent: '1e190f76-71cb-4bd3-8ee2-d81be7f5a508', organizationId: 'forged' }]) {
      expect(() => confirmStaffRoleEdit(value)).toThrowError(expect.objectContaining(validationError));
    }
  });
});

describe('permission catalogue metadata (GYM-82)', () => {
  it('describes every catalogue key exactly once', () => {
    expect([...permissionMetadataKeys].sort()).toEqual(
      [...permissionKeys].sort(),
    );
    for (const key of permissionMetadataKeys) {
      const presentation = permissionMetadataFor(key);
      expect(presentation.label.trim().length).toBeGreaterThan(0);
      expect(
        permissionGroups.some((group) => group.id === presentation.group),
      ).toBe(true);
    }
  });

  it('never presents a non-grantable key as grantable', () => {
    for (const key of permissionMetadataKeys) {
      expect(permissionMetadataFor(key)).toBeDefined();
      expect(permissionCatalog[key].grantable).toBe(
        key === 'plans.create' || key === 'plans.update' ? false : true,
      );
    }
  });

  it('reports the implemented actions as a subset of the grantable keys', () => {
    for (const key of implementedActions) {
      expect(isImplementedAction(key)).toBe(true);
      expect(permissionCatalog[key].grantable).toBe(true);
    }
    // The registry is the single source of truth: it holds no duplicate and
    // the helper answers for exactly the registered keys. These are the
    // invariants a superseding registry (GYM-92 adds the membership actions)
    // has to keep, so they hold with either registry in the tree.
    expect(new Set(implementedActions).size).toBe(implementedActions.length);
    for (const key of permissionKeys) {
      expect(isImplementedAction(key)).toBe(implementedActions.includes(key));
    }
  });

  it('labels every group the editor renders', () => {
    for (const group of permissionGroups) {
      expect(permissionGroupLabel(group.id)).toBe(group.label);
    }
  });
});
