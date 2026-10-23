import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const privateSchema = pgSchema('private');

/** Short-lived, actor-bound receipt for one reviewed staff reassignment. */
export const staffAssignmentEditIntents = privateSchema.table(
  'staff_assignment_edit_intents',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    staffMembershipId: uuid('staff_membership_id').notNull(),
    actorAuthUserId: uuid('actor_auth_user_id').notNull(),
    sourceRevision: integer('source_revision').notNull(),
    customRoleId: uuid('custom_role_id').notNull(),
    siteIds: uuid('site_ids').array().notNull(),
    rolePermissionFingerprint: text('role_permission_fingerprint').notNull(),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    consumedAt: timestamp('consumed_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);
