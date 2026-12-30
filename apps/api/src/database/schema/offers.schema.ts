import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgSchema,
  primaryKey,
  smallint,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { membershipPlans } from './membership-plans.schema.js';
import { organizations } from './organizations.schema.js';

export const offerAudiences = ['new', 'renewal', 'all'] as const;
export const offerReductions = ['price', 'amount', 'percent'] as const;

export const offers = pgSchema('app').table(
  'offers',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    name: text('name').notNull(),
    audience: text('audience').$type<(typeof offerAudiences)[number]>().notNull(),
    reduction: text('reduction').$type<(typeof offerReductions)[number]>().notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }),
    percentOff: smallint('percent_off'),
    startsOn: date('starts_on'),
    endsOn: date('ends_on'),
    stoppedAt: timestamp('stopped_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('offers_org_id_key').on(t.organizationId, t.id),
    check('offers_name_check', sql`btrim(${t.name}) <> '' AND char_length(${t.name}) <= 100`),
    check('offers_audience_check', sql`${t.audience} IN ('new', 'renewal', 'all')`),
    check(
      'offers_reduction_check',
      sql`CASE ${t.reduction}
        WHEN 'percent' THEN ${t.amountMinor} IS NULL AND ${t.percentOff} IS NOT NULL AND ${t.percentOff} BETWEEN 1 AND 99
        WHEN 'price' THEN ${t.percentOff} IS NULL AND ${t.amountMinor} IS NOT NULL AND ${t.amountMinor} > 0
        WHEN 'amount' THEN ${t.percentOff} IS NULL AND ${t.amountMinor} IS NOT NULL AND ${t.amountMinor} > 0
        ELSE false
      END`,
    ),
    check('offers_dates_check', sql`${t.startsOn} IS NULL OR ${t.endsOn} IS NULL OR ${t.startsOn} <= ${t.endsOn}`),
    foreignKey({
      name: 'offers_organization_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
  ],
);

export const offerPlans = pgSchema('app').table(
  'offer_plans',
  {
    organizationId: uuid('organization_id').notNull(),
    offerId: uuid('offer_id').notNull(),
    membershipPlanId: uuid('membership_plan_id').notNull(),
  },
  (t) => [
    primaryKey({ name: 'offer_plans_pkey', columns: [t.organizationId, t.offerId, t.membershipPlanId] }),
    foreignKey({
      name: 'offer_plans_offer_fkey',
      columns: [t.organizationId, t.offerId],
      foreignColumns: [offers.organizationId, offers.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'offer_plans_plan_fkey',
      columns: [t.organizationId, t.membershipPlanId],
      foreignColumns: [membershipPlans.organizationId, membershipPlans.id],
    }).onDelete('restrict'),
    index('offer_plans_plan_idx').on(t.organizationId, t.membershipPlanId),
  ],
);
