import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  uuid,
  bigint,
  integer,
  unique,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';
import { sites } from './sites.schema.js';
import { customers } from './customers.schema.js';
import { membershipPlans } from './membership-plans.schema.js';

export const membershipStatuses = [
  'active',
  'expired',
  'cancelled',
  'suspended',
] as const;
export const memberships = pgSchema('app').table(
  'memberships',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    membershipPlanId: uuid('membership_plan_id').notNull(),
    startDate: date('start_date', { mode: 'string' }).notNull(),
    endDate: date('end_date', { mode: 'string' }).notNull(),
    priceMinor: bigint('price_minor', { mode: 'bigint' }).notNull(),
    intervalMonths: integer('interval_months').notNull(),
    calendarRuleId: text('calendar_rule_id').notNull(),
    currency: text('currency').notNull(),
    status: text('status')
      .$type<(typeof membershipStatuses)[number]>()
      .notNull()
      .default('active'),
    importedFromFile: boolean('imported_from_file').notNull().default(false),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'memberships_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'memberships_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'memberships_customer_fkey',
      columns: [t.organizationId, t.siteId, t.customerId],
      foreignColumns: [
        customers.organizationId,
        customers.siteId,
        customers.id,
      ],
    })
      .onDelete('restrict')
      .onUpdate('cascade'),
    foreignKey({
      name: 'memberships_plan_fkey',
      columns: [t.organizationId, t.membershipPlanId],
      foreignColumns: [membershipPlans.organizationId, membershipPlans.id],
    }).onDelete('restrict'),
    check('memberships_dates_check', sql`${t.endDate} >= ${t.startDate}`),
    check('memberships_currency_check', sql`${t.currency} ~ '^[A-Z]{3}$'`),
    check(
      'memberships_status_check',
      sql`${t.status} IN ('active', 'expired', 'cancelled', 'suspended')`,
    ),
    unique('memberships_org_site_customer_id_key').on(
      t.organizationId,
      t.siteId,
      t.customerId,
      t.id,
    ),
    check(
      'memberships_price_minor_check',
      sql`${t.priceMinor} >= 0`,
    ),
    check(
      'memberships_interval_months_check',
      sql`${t.intervalMonths} > 0`,
    ),
    check(
      'memberships_calendar_rule_check',
      sql`${t.calendarRuleId} = 'calendar_anniversary_v1'`,
    ),
    index('memberships_org_site_status_idx').on(
      t.organizationId,
      t.siteId,
      t.status,
    ),
    index('memberships_plan_idx').on(t.organizationId, t.membershipPlanId),
    index('memberships_org_deadline_idx')
      .on(t.organizationId, t.endDate.desc(), t.id.desc())
      .where(sql`${t.status} IN ('active', 'expired')`),
    index('memberships_org_active_end_date_idx')
      .on(t.organizationId, t.endDate, t.id)
      .where(sql`${t.status} = 'active'`),
  ],
);
