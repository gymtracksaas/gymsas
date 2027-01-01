import {
  pgSchema,
  timestamp,
  time,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

const app = pgSchema('app');

export const sites = app.table(
  'sites',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    name: varchar('name', { length: 150 }).notNull(),
    timezone: varchar('timezone', { length: 50 })
      .notNull()
      .default('Africa/Casablanca'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    cashClosingTime: time('cash_closing_time').notNull().default('06:00'),
  },
  (t) => [
    unique('sites_org_id_key').on(t.organizationId, t.id),
  ],
);
