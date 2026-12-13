import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { membershipPeriods } from './membership-periods.schema.js';
import { sites } from './sites.schema.js';

export const paymentMethods = ['cash'] as const;

export const payments = pgSchema('app').table(
  'payments',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    membershipPeriodId: uuid('membership_period_id').notNull(),
    amountMinor: bigint('amount_minor', { mode: 'bigint' }).notNull(),
    currency: varchar('currency', { length: 3 }).notNull().default('MAD'),
    method: text('method')
      .$type<(typeof paymentMethods)[number]>()
      .notNull()
      .default('cash'),
    receivedAt: timestamp('received_at', { withTimezone: true }).notNull(),
    recordedAt: timestamp('recorded_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    recordedByAuthUserId: uuid('recorded_by_auth_user_id').notNull(),
    collectedSiteId: uuid('collected_site_id').notNull(),
    backdateReason: text('backdate_reason'),
  },
  (t) => [
    foreignKey({
      name: 'payments_period_fkey',
      columns: [t.organizationId, t.membershipPeriodId],
      foreignColumns: [
        membershipPeriods.organizationId,
        membershipPeriods.id,
      ],
    }).onDelete('restrict'),
    foreignKey({
      name: 'payments_collection_site_fkey',
      columns: [t.organizationId, t.collectedSiteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    unique('payments_org_id_key').on(t.organizationId, t.id),
    unique('payments_org_period_id_key').on(
      t.organizationId,
      t.membershipPeriodId,
      t.id,
    ),
    index('payments_summary_collector_groups_idx')
      .on(t.organizationId, t.collectedSiteId, t.recordedByAuthUserId)
      .where(sql`${t.amountMinor} > 0`),
    index('payments_period_idx').on(
      t.organizationId,
      t.membershipPeriodId,
      t.recordedAt,
    ),
    index('payments_recorded_by_idx').on(
      t.organizationId,
      t.recordedByAuthUserId,
      t.recordedAt,
    ),
    index('payments_collection_site_idx').on(
      t.organizationId,
      t.collectedSiteId,
      t.recordedAt,
    ),
    index('payments_org_recorded_at_idx').on(t.organizationId, t.recordedAt.desc(), t.id.desc()),
    index('payments_org_received_at_idx').on(
      t.organizationId,
      t.receivedAt.desc(),
      t.id.desc(),
    ),
    check('payments_amount_check', sql`${t.amountMinor} > 0`),
    check('payments_currency_check', sql`${t.currency} = 'MAD'`),
    check('payments_method_check', sql`${t.method} = 'cash'`),
    check(
      'payments_backdate_reason_check',
      sql`${t.backdateReason} IS NULL OR btrim(${t.backdateReason}) <> ''`,
    ),
  ],
);
