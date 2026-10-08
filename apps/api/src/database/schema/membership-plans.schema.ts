import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  numeric,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';

export const membershipPlans = pgSchema('app').table(
  'membership_plans',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    name: varchar('name', { length: 150 }).notNull(),
    description: text('description'),
    durationMonths: integer('duration_months').notNull(),
    price: numeric('price', { precision: 12, scale: 2 }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('MAD'),
    isActive: boolean('is_active').notNull().default(true),
    calendarRuleId: text('calendar_rule_id')
      .notNull()
      .default('calendar_anniversary_v1'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'membership_plans_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
    unique('membership_plans_org_id_key').on(t.organizationId, t.id),
    check('membership_plans_name_check', sql`btrim(${t.name}) <> ''`),
    check(
      'membership_plans_duration_months_check',
      sql`${t.durationMonths} > 0`,
    ),
    check(
      'membership_plans_price_check',
      sql`${t.price} >= 0 AND ${t.price} <> 'NaN'::numeric`,
    ),
    check('membership_plans_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'membership_plans_calendar_rule_check',
      sql`${t.calendarRuleId} = 'calendar_anniversary_v1'`,
    ),
    index('membership_plans_org_active_idx').on(t.organizationId, t.isActive),
  ],
);
