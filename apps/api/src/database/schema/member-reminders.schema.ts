import { sql } from 'drizzle-orm';
import {
  check,
  date,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.schema.js';
import { membershipPeriods } from './membership-periods.schema.js';
import { memberships } from './memberships.schema.js';

export const memberReminderKinds = ['expiring', 'expired', 'overdue'] as const;
export const memberReminderLanguages = ['fr', 'darija', 'en'] as const;

export const memberReminders = pgSchema('app').table(
  'member_reminders',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    membershipId: uuid('membership_id').notNull(),
    periodId: uuid('period_id'),
    kind: text('kind').$type<(typeof memberReminderKinds)[number]>().notNull(),
    language: text('language').$type<(typeof memberReminderLanguages)[number]>().notNull(),
    subjectDate: date('subject_date', { mode: 'string' }).notNull(),
    sentAt: timestamp('sent_at', { withTimezone: true }).notNull().defaultNow(),
    sentByAuthUserId: uuid('sent_by_auth_user_id').notNull(),
    sentByName: text('sent_by_name'),
  },
  (t) => [
    check('member_reminders_kind_check', sql`${t.kind} IN ('expiring', 'expired', 'overdue')`),
    check('member_reminders_language_check', sql`${t.language} IN ('fr', 'darija', 'en')`),
    check('member_reminders_overdue_period_check', sql`${t.kind} <> 'overdue' OR ${t.periodId} IS NOT NULL`),
    check(
      'member_reminders_sent_by_name_check',
      sql`${t.sentByName} IS NULL OR char_length(${t.sentByName}) BETWEEN 1 AND 120`,
    ),
    foreignKey({
      name: 'member_reminders_customer_fkey',
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'member_reminders_membership_fkey',
      columns: [t.membershipId],
      foreignColumns: [memberships.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'member_reminders_period_fkey',
      columns: [t.periodId],
      foreignColumns: [membershipPeriods.id],
    }).onDelete('restrict'),
    index('member_reminders_customer_idx').on(t.organizationId, t.customerId, t.sentAt.desc()),
    index('member_reminders_membership_idx').on(t.membershipId).where(sql`${t.membershipId} IS NOT NULL`),
  ],
);
