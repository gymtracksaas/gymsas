import { desc, sql } from 'drizzle-orm';
import {
  bigint,
  check,
  date,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { memberships } from './memberships.schema.js';
import { offers } from './offers.schema.js';

export const membershipPeriodStatuses = [
  'expected',
  'exempt',
  'cancelled',
] as const;

export const membershipPeriods = pgSchema('app').table(
  'membership_periods',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOnExclusive: date('ends_on_exclusive', { mode: 'string' }).notNull(),
    dueDate: date('due_date', { mode: 'string' }).notNull(),
    priceMinor: bigint('price_minor', { mode: 'bigint' }).notNull(),
    status: text('status')
      .$type<(typeof membershipPeriodStatuses)[number]>()
      .notNull()
      .default('expected'),
    exemptReason: text('exempt_reason'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    origin: text('origin')
      .$type<'collected' | 'unpaid' | 'free'>()
      .notNull()
      .default('unpaid'),
    cancelledAt: timestamp('cancelled_at', { withTimezone: true }),
    cancelledByAuthUserId: uuid('cancelled_by_auth_user_id'),
    cancelReason: text('cancel_reason'),
    offerId: uuid('offer_id'),
    offerName: text('offer_name'),
    normalPriceMinor: bigint('normal_price_minor', { mode: 'bigint' }),
  },
  (t) => [
    foreignKey({
      name: 'membership_periods_membership_fkey',
      columns: [t.organizationId, t.siteId, t.customerId, t.membershipId],
      foreignColumns: [
        memberships.organizationId,
        memberships.siteId,
        memberships.customerId,
        memberships.id,
      ],
    })
      .onDelete('restrict')
      .onUpdate('cascade'),
    foreignKey({
      name: 'membership_periods_offer_fkey',
      columns: [t.organizationId, t.offerId],
      foreignColumns: [offers.organizationId, offers.id],
    }).onDelete('restrict'),
    index('membership_periods_offer_idx').on(t.organizationId, t.offerId).where(sql`offer_id IS NOT NULL`),
    check(
      'membership_periods_offer_check',
      sql`num_nonnulls(${t.offerId}, ${t.offerName}, ${t.normalPriceMinor}) = 0 OR (num_nonnulls(${t.offerId}, ${t.offerName}, ${t.normalPriceMinor}) = 3 AND ${t.priceMinor} > 0 AND ${t.normalPriceMinor} > ${t.priceMinor})`,
    ),
    uniqueIndex('membership_periods_org_id_key').on(t.organizationId, t.id),
    index('membership_periods_membership_idx').on(
      t.organizationId,
      t.membershipId,
      t.startsOn,
    ),
    index('membership_periods_due_idx')
      .on(t.organizationId, t.dueDate)
      .where(sql`status = 'expected'`),
    index('membership_periods_org_starts_on_idx').on(
      t.organizationId,
      desc(t.startsOn),
      desc(t.id),
    ),
    check(
      'membership_periods_dates_check',
      sql`${t.endsOnExclusive} > ${t.startsOn}`,
    ),
    check('membership_periods_price_check', sql`${t.priceMinor} >= 0`),
    check(
      'membership_periods_status_check',
      sql`${t.status} IN ('expected', 'exempt', 'cancelled')`,
    ),
    check(
      'membership_periods_exempt_check',
      sql`(${t.status} = 'exempt' AND ${t.priceMinor} = 0 AND ${t.exemptReason} IS NOT NULL AND btrim(${t.exemptReason}) <> '') OR (${t.status} <> 'exempt' AND ${t.exemptReason} IS NULL)`,
    ),
    check(
      'membership_periods_expected_price_check',
      sql`${t.status} <> 'expected' OR ${t.priceMinor} > 0`,
    ),
    check(
      'membership_periods_origin_check',
      sql`${t.origin} IN ('collected', 'unpaid', 'free')`,
    ),
    check(
      'membership_periods_cancel_check',
      sql`(${t.status} = 'cancelled' AND ((${t.cancelledAt} IS NULL AND ${t.cancelledByAuthUserId} IS NULL AND ${t.cancelReason} IS NULL) OR (${t.cancelledAt} IS NOT NULL AND ${t.cancelledByAuthUserId} IS NOT NULL AND ${t.cancelReason} IS NOT NULL AND length(btrim(${t.cancelReason})) > 0))) OR (${t.status} <> 'cancelled' AND ${t.cancelledAt} IS NULL AND ${t.cancelledByAuthUserId} IS NULL AND ${t.cancelReason} IS NULL)`,
    ),
    // NOTE: The PostgreSQL EXCLUDE constraint membership_periods_no_overlap
    // using gist/daterange cannot be represented accurately in this version of Drizzle.
    // It is enforced canonically by the migration.
  ],
);
