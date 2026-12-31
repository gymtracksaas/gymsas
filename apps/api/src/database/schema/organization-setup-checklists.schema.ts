import { boolean, pgSchema, timestamp, uuid } from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

export const organizationSetupChecklists = pgSchema('app').table('organization_setup_checklists', {
  organizationId: uuid('organization_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  hidden: boolean('hidden').notNull().default(false),
  skippedStaff: boolean('skipped_staff').notNull().default(false),
  skippedOffers: boolean('skipped_offers').notNull().default(false),
  skippedInsurance: boolean('skipped_insurance').notNull().default(false),
  skippedSchedule: boolean('skipped_schedule').notNull().default(false),
  skippedFees: boolean('skipped_fees').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
