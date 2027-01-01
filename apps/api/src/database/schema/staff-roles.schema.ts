import { sql } from 'drizzle-orm';
import {
  check,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

const app = pgSchema('app');

/**
 * Organisation-scoped custom staff role (GYM-81 expand phase).
 *
 * Mirrors `supabase/migrations/20261019120000_rbac_foundation.sql`. Legacy
 * `owner`/`manager` are NOT stored here: the protected Owner stays
 * `staff_memberships.role = 'owner'`, and `owner`/`platform_admin` are rejected
 * as role names so a custom role can never masquerade as either.
 */
export const staffRoles = app.table(
  'staff_roles',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 60 }).notNull(),
    /**
     * Version of the permission catalogue this role was authored against.
     * Recorded for future catalogue gating; the evaluator does not consult it
     * yet — it grants only keys present, known and grantable in the current
     * catalogue, so an old or unknown version grants nothing implicitly.
     */
    catalogVersion: integer('catalog_version').notNull().default(1),
    /** Monotonic edit revision; distinct from the permission catalogue version. */
    editRevision: integer('edit_revision').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    check('staff_roles_name_check', sql`btrim(${t.name}) <> ''`),
    check('staff_roles_catalog_version_check', sql`${t.catalogVersion} > 0`),
    check('staff_roles_edit_revision_check', sql`${t.editRevision} > 0`),
    check(
      'staff_roles_reserved_name_check',
      sql`lower(btrim(${t.name})) NOT IN ('owner', 'platform_admin')`,
    ),
    // Composite target for staff_memberships(organization_id, custom_role_id).
    unique('staff_roles_org_id_key').on(t.organizationId, t.id),
    uniqueIndex('staff_roles_org_name_uidx').on(
      t.organizationId,
      sql`lower(btrim(${t.name}))`,
    ),
  ],
);

/**
 * Immutable permission keys granted to a role. The stored key set is bounded by
 * `staff_role_permissions_key_check` to the grantable v1 catalogue keys;
 * Owner-only operations have no storable key.
 */
export const staffRolePermissionKeys = [
  'cash.handover.read',
  'members.read',
  'members.create',
  'members.update',
  'members.move',
  'members.archive',
  'plans.read',
  'memberships.read',
  'memberships.create',
  'memberships.update',
  'periods.read',
  'periods.generate',
  'payments.read',
  'payments.collect',
  'payments.price.change',
  'payments.summary.read',
  'receipts.find',
  'closures.manage',
  'schedule.read',
  'schedule.edit',
  'schedule.own.edit',
] as const;

export type StaffRolePermissionKey = (typeof staffRolePermissionKeys)[number];

const permissionKeyList = staffRolePermissionKeys
  .map((key) => `'${key}'`)
  .join(', ');

export const staffRolePermissions = app.table(
  'staff_role_permissions',
  {
    staffRoleId: uuid('staff_role_id')
      .notNull()
      .references(() => staffRoles.id, { onDelete: 'cascade' }),
    permissionKey: text('permission_key').$type<StaffRolePermissionKey>().notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    primaryKey({ columns: [t.staffRoleId, t.permissionKey] }),
    check(
      'staff_role_permissions_key_check',
      sql`${t.permissionKey} IN (${sql.raw(permissionKeyList)})`,
    ),
  ],
);
