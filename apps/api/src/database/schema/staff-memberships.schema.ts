import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';
import { staffRoles } from './staff-roles.schema.js';

const app = pgSchema('app');

/**
 * Legacy staff role values. Kept exactly as before for the expand phase; a
 * custom-role membership leaves `role` NULL and carries `custom_role_id`
 * instead. The contract phase (a later ticket) may drop `manager`, but no
 * legacy predicate is removed here.
 */
export const staffRoleValues = ['owner', 'manager'] as const;

export type StaffRole = (typeof staffRoleValues)[number];

export const staffMemberships = app.table(
  'staff_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    authUserId: uuid('auth_user_id').notNull(),
    /** NULL for a custom-role membership; see `customRoleId`. */
    role: text('role').$type<StaffRole>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
    /**
     * The one custom role that governs this membership. Added last so it
     * matches the database attnum order of the expand migration.
     */
    customRoleId: uuid('custom_role_id'),
    /** Organization-scoped contact snapshot supplied by the creating Owner. */
    displayName: text('display_name'),
    contactEmail: text('contact_email'),
    /** Assignment concurrency counter; advanced by an Owner reassignment only. */
    assignmentRevision: integer('assignment_revision').notNull().default(1),
  },
  (t) => [
    unique('staff_memberships_org_id_key').on(t.organizationId, t.id),
    check(
      'staff_memberships_role_check',
      sql`${t.role} IS NULL OR ${t.role} IN ('owner', 'manager')`,
    ),
    // An active membership resolves to exactly one role; a revoked row may hold
    // none. Paired with the mutual-exclusion check below, this is exactly one.
    check(
      'staff_memberships_effective_role_check',
      sql`${t.revokedAt} IS NOT NULL OR ${t.role} IS NOT NULL OR ${t.customRoleId} IS NOT NULL`,
    ),
    // Never both a legacy role and a custom role: a custom role cannot
    // masquerade as the protected Owner.
    check(
      'staff_memberships_role_exclusive_check',
      sql`${t.role} IS NULL OR ${t.customRoleId} IS NULL`,
    ),
    // Cross-organisation role assignment is rejected by the composite key.
    // RESTRICT: an assigned role cannot be deleted (GYM-74 open item 2, a).
    foreignKey({
      name: 'staff_memberships_custom_role_fkey',
      columns: [t.organizationId, t.customRoleId],
      foreignColumns: [staffRoles.organizationId, staffRoles.id],
    }).onDelete('restrict'),
    uniqueIndex('staff_memberships_active_member_uidx')
      .on(t.organizationId, t.authUserId)
      .where(sql`${t.revokedAt} IS NULL`),
    uniqueIndex('staff_memberships_single_active_owner_uidx')
      .on(t.organizationId)
      .where(sql`${t.role} = 'owner' AND ${t.revokedAt} IS NULL`),
    index('staff_memberships_org_custom_role_idx').on(
      t.organizationId,
      t.customRoleId,
    ),
  ],
);
