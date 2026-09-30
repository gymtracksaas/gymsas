import { sql } from 'drizzle-orm';
import {
  foreignKey,
  index,
  pgSchema,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';

import { sites } from './sites.schema.js';
import { staffMemberships } from './staff-memberships.schema.js';

const app = pgSchema('app');

export const siteAssignments = app.table(
  'site_assignments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    staffMembershipId: uuid('staff_membership_id').notNull(),
    siteId: uuid('site_id').notNull(),
    assignedAt: timestamp('assigned_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    revokedAt: timestamp('revoked_at', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'site_assignments_membership_fk',
      columns: [t.organizationId, t.staffMembershipId],
      foreignColumns: [staffMemberships.organizationId, staffMemberships.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'site_assignments_site_fk',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('cascade'),
    uniqueIndex('site_assignments_active_uidx')
      .on(t.staffMembershipId, t.siteId)
      .where(sql`${t.revokedAt} IS NULL`),
    index('site_assignments_org_site_idx').on(t.organizationId, t.siteId),
    index('site_assignments_org_membership_idx').on(
      t.organizationId,
      t.staffMembershipId,
    ),
  ],
);
