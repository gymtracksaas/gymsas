import { describe, expect, it } from 'vitest';
import { getTableConfig } from 'drizzle-orm/pg-core';

import {
  staffMemberships,
  staffRolePermissions,
  staffRoles,
} from './index.js';

describe('custom-role SQL mapping (GYM-81 expand)', () => {
  it('maps app.staff_roles exactly', () => {
    const config = getTableConfig(staffRoles);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('staff_roles');
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'organization_id',
      'name',
      'catalog_version',
      'edit_revision',
      'created_at',
    ]);
    expect(config.checks.map((check) => check.name)).toEqual([
      'staff_roles_name_check',
      'staff_roles_catalog_version_check',
      'staff_roles_edit_revision_check',
      'staff_roles_reserved_name_check',
    ]);
    expect(config.foreignKeys.map((fk) => fk.getName())).toEqual([
      expect.stringContaining('staff_roles_organization_id'),
    ]);
    expect(config.foreignKeys.map((fk) => fk.onDelete)).toEqual(['cascade']);
    expect(config.uniqueConstraints.map((unique) => unique.name)).toEqual([
      'staff_roles_org_id_key',
    ]);
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      'staff_roles_org_name_uidx',
    ]);
    expect(staffRoles.id.hasDefault).toBe(true);
    expect(staffRoles.catalogVersion.default).toBe(1);
    expect(staffRoles.editRevision.default).toBe(1);
  });

  it('maps app.staff_role_permissions exactly', () => {
    const config = getTableConfig(staffRolePermissions);
    expect(config.schema).toBe('app');
    expect(config.name).toBe('staff_role_permissions');
    expect(config.columns.map((column) => column.name)).toEqual([
      'staff_role_id',
      'permission_key',
      'created_at',
    ]);
    expect(config.primaryKeys).toHaveLength(1);
    expect(config.checks.map((check) => check.name)).toEqual([
      'staff_role_permissions_key_check',
    ]);
    expect(config.foreignKeys.map((fk) => fk.getName())).toEqual([
      expect.stringContaining('staff_role_permissions_staff_role_id'),
    ]);
    expect(config.foreignKeys.map((fk) => fk.onDelete)).toEqual(['cascade']);
  });

  it('makes the legacy role nullable and adds exactly one custom role reference', () => {
    const config = getTableConfig(staffMemberships);
    expect(config.columns.map((column) => column.name)).toEqual([
      'id',
      'organization_id',
      'auth_user_id',
      'role',
      'created_at',
      'revoked_at',
      'custom_role_id',
      'display_name',
      'contact_email',
      'assignment_revision',
    ]);
    // A custom-role membership stores no fabricated legacy role.
    expect(staffMemberships.role.notNull).toBe(false);
    expect(staffMemberships.customRoleId.notNull).toBe(false);
    expect(config.checks.map((check) => check.name)).toEqual([
      'staff_memberships_role_check',
      'staff_memberships_effective_role_check',
      'staff_memberships_role_exclusive_check',
    ]);
    expect(config.foreignKeys.map((fk) => fk.getName())).toEqual([
      expect.stringContaining('staff_memberships_organization_id'),
      'staff_memberships_custom_role_fkey',
    ]);
    expect(config.foreignKeys.map((fk) => fk.onDelete)).toEqual([
      'cascade',
      'restrict',
    ]);
    // Cross-organisation assignment is a composite key, not a service check.
    const customRoleFk = config.foreignKeys[1];
    expect(customRoleFk.reference().columns.map((column) => column.name)).toEqual([
      'organization_id',
      'custom_role_id',
    ]);
    expect(
      customRoleFk.reference().foreignColumns.map((column) => column.name),
    ).toEqual(['organization_id', 'id']);
    expect(config.uniqueConstraints.map((unique) => unique.name)).toEqual([
      'staff_memberships_org_id_key',
    ]);
    expect(config.indexes.map((index) => index.config.name)).toEqual([
      'staff_memberships_active_member_uidx',
      'staff_memberships_single_active_owner_uidx',
      'staff_memberships_org_custom_role_idx',
    ]);
  });
});
