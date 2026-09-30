import { sql } from 'drizzle-orm';
import {
  check,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

const app = pgSchema('app');

export const staffRoles = ['owner', 'manager'] as const;

export type StaffRole = (typeof staffRoles)[number];

export const staffMemberships = app.table(
  'staff_memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    authUserId: uuid('auth_user_id').notNull(),
    role: text('role').notNull().$type<StaffRole>(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    unique('staff_memberships_org_id_key').on(t.organizationId, t.id),
    check(
      'staff_memberships_role_check',
      sql`${t.role} IN ('owner', 'manager')`,
    ),
    uniqueIndex('staff_memberships_active_member_uidx')
      .on(t.organizationId, t.authUserId)
      .where(sql`${t.revokedAt} IS NULL`),
    uniqueIndex('staff_memberships_single_active_owner_uidx')
      .on(t.organizationId)
      .where(sql`${t.role} = 'owner' AND ${t.revokedAt} IS NULL`),
  ],
);
