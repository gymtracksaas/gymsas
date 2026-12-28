import { sql } from 'drizzle-orm';
import {
  bigint,
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.schema.js';
import { memberships } from './memberships.schema.js';
import { membershipPeriods } from './membership-periods.schema.js';
import { sites } from './sites.schema.js';

const app = pgSchema('app');

export const siteClosures = app.table(
  'site_closures',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    startsOn: date('starts_on', { mode: 'string' }).notNull(),
    endsOn: date('ends_on', { mode: 'string' }).notNull(),
    reason: text('reason').notNull(),
    createdByAuthUserId: uuid('created_by_auth_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    unique('site_closures_org_id_key').on(t.organizationId, t.id),
    check('site_closures_dates_check', sql`${t.endsOn} >= ${t.startsOn}`),
    check('site_closures_span_check', sql`${t.endsOn} - ${t.startsOn} <= 366`),
    check(
      'site_closures_reason_check',
      sql`length(btrim(${t.reason})) > 0 AND char_length(${t.reason}) <= 500`,
    ),
    foreignKey({
      name: 'site_closures_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    index('site_closures_org_created_idx').on(
      t.organizationId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('site_closures_site_dates_idx').on(
      t.organizationId,
      t.siteId,
      t.startsOn,
      t.endsOn,
    ),
  ],
);

export const siteClosureExtensions = app.table(
  'site_closure_extensions',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    closureId: uuid('closure_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    beforeStartDate: date('before_start_date', { mode: 'string' }).notNull(),
    afterStartDate: date('after_start_date', { mode: 'string' }).notNull(),
    beforeEndDate: date('before_end_date', { mode: 'string' }).notNull(),
    afterEndDate: date('after_end_date', { mode: 'string' }).notNull(),
    lostDays: integer('lost_days').notNull(),
    status: text('status').$type<'active' | 'undone'>().notNull().default('active'),
    createdByAuthUserId: uuid('created_by_auth_user_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    undoneByAuthUserId: uuid('undone_by_auth_user_id'),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
  },
  (t) => [
    unique('site_closure_extensions_org_id_key').on(t.organizationId, t.id),
    unique('site_closure_extensions_closure_membership_key').on(
      t.organizationId,
      t.closureId,
      t.membershipId,
    ),
    check('site_closure_extensions_lost_days_check', sql`${t.lostDays} >= 0`),
    check(
      'site_closure_extensions_dates_check',
      sql`${t.afterStartDate} >= ${t.beforeStartDate}
        AND ${t.afterEndDate} >= ${t.afterStartDate}
        AND ${t.afterEndDate} = ${t.beforeEndDate}
          + (${t.afterStartDate} - ${t.beforeStartDate}) + ${t.lostDays}
        AND (${t.lostDays} > 0 OR ${t.afterStartDate} > ${t.beforeStartDate})`,
    ),
    check(
      'site_closure_extensions_status_check',
      sql`${t.status} IN ('active', 'undone')`,
    ),
    check(
      'site_closure_extensions_undo_check',
      sql`(${t.status} = 'active' AND ${t.undoneByAuthUserId} IS NULL AND ${t.undoneAt} IS NULL)
        OR (${t.status} = 'undone' AND ${t.undoneByAuthUserId} IS NOT NULL AND ${t.undoneAt} IS NOT NULL)`,
    ),
    foreignKey({
      name: 'site_closure_extensions_closure_fkey',
      columns: [t.organizationId, t.closureId],
      foreignColumns: [siteClosures.organizationId, siteClosures.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extensions_membership_fkey',
      columns: [t.organizationId, t.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extensions_customer_fkey',
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extensions_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    index('site_closure_extensions_closure_idx').on(
      t.organizationId,
      t.closureId,
      t.createdAt,
      t.id,
    ),
    index('site_closure_extensions_membership_idx').on(
      t.organizationId,
      t.membershipId,
      t.createdAt,
      t.id,
    ),
  ],
);

export const siteClosureExtensionPeriods = app.table(
  'site_closure_extension_periods',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    extensionId: uuid('extension_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    periodId: uuid('period_id').notNull(),
    beforeStartsOn: date('before_starts_on', { mode: 'string' }).notNull(),
    beforeEndsOnExclusive: date('before_ends_on_exclusive', { mode: 'string' }).notNull(),
    beforeDueDate: date('before_due_date', { mode: 'string' }).notNull(),
    afterStartsOn: date('after_starts_on', { mode: 'string' }).notNull(),
    afterEndsOnExclusive: date('after_ends_on_exclusive', { mode: 'string' }).notNull(),
    afterDueDate: date('after_due_date', { mode: 'string' }).notNull(),
  },
  (t) => [
    unique('site_closure_extension_periods_extension_period_key').on(
      t.organizationId,
      t.extensionId,
      t.periodId,
    ),
    foreignKey({
      name: 'site_closure_extension_periods_extension_fkey',
      columns: [t.organizationId, t.extensionId],
      foreignColumns: [siteClosureExtensions.organizationId, siteClosureExtensions.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extension_periods_membership_fkey',
      columns: [t.organizationId, t.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extension_periods_period_fkey',
      columns: [t.organizationId, t.periodId],
      foreignColumns: [membershipPeriods.organizationId, membershipPeriods.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extension_periods_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    index('site_closure_extension_periods_period_idx').on(
      t.organizationId,
      t.periodId,
      t.id,
    ),
  ],
);

export const siteClosureExtensionDays = app.table(
  'site_closure_extension_days',
  {
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    extensionId: uuid('extension_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    day: date('day', { mode: 'string' }).notNull(),
    active: boolean('active').notNull().default(true),
  },
  (t) => [
    uniqueIndex('site_closure_extension_days_active_key')
      .on(t.organizationId, t.membershipId, t.day)
      .where(sql`${t.active}`),
    foreignKey({
      name: 'site_closure_extension_days_extension_fkey',
      columns: [t.organizationId, t.extensionId],
      foreignColumns: [siteClosureExtensions.organizationId, siteClosureExtensions.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extension_days_membership_fkey',
      columns: [t.organizationId, t.membershipId],
      foreignColumns: [memberships.organizationId, memberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'site_closure_extension_days_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
  ],
);
