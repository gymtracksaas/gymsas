import { boolean, pgSchema, timestamp, uuid } from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

const app = pgSchema('app');

export const organizationCashSettings = app.table('organization_cash_settings', {
  organizationId: uuid('organization_id')
    .primaryKey()
    .references(() => organizations.id, { onDelete: 'cascade' }),
  cashPinRequired: boolean('cash_pin_required').notNull().default(false),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedByAuthUserId: uuid('updated_by_auth_user_id'),
});
