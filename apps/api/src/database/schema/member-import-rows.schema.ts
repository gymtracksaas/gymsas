import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  date,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uniqueIndex,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.schema.js';
import { memberImportDrafts } from './member-import-drafts.schema.js';

export const memberImportRowStates = ['ready', 'duplicate', 'error', 'skipped'] as const;
export const memberImportRowOutcomes = ['waiting', 'imported', 'refused', 'skipped'] as const;
export const memberImportRefusalReasons = ['DUPLICATE_MEMBER', 'DUPLICATE_ROW', 'INVALID_ROW'] as const;

export const memberImportRows = pgSchema('app').table(
  'member_import_rows',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    draftId: uuid('draft_id').notNull(),
    rowNumber: integer('row_number').notNull(),
    fullName: varchar('full_name', { length: 201 }),
    phone: varchar('phone', { length: 30 }),
    unreadablePhone: varchar('unreadable_phone', { length: 1000 }),
    email: varchar('email', { length: 255 }),
    unreadableEmail: varchar('unreadable_email', { length: 1000 }),
    planName: varchar('plan_name', { length: 151 }),
    endDate: date('end_date', { mode: 'string' }),
    unreadableEndDate: varchar('unreadable_end_date', { length: 1000 }),
    state: text('state').$type<(typeof memberImportRowStates)[number]>().notNull().default('ready'),
    errorCodes: jsonb('error_codes').$type<string[]>().notNull().default([]),
    duplicateMatches: jsonb('duplicate_matches').$type<unknown[]>().notNull().default([]),
    selected: boolean('selected').notNull().default(false),
    wasCorrected: boolean('was_corrected').notNull().default(false),
    outcome: text('outcome').$type<(typeof memberImportRowOutcomes)[number]>(),
    refusalReason: text('refusal_reason').$type<(typeof memberImportRefusalReasons)[number]>(),
    customerId: uuid('customer_id'),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'member_import_rows_draft_fkey',
      columns: [t.organizationId, t.draftId],
      foreignColumns: [memberImportDrafts.organizationId, memberImportDrafts.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'member_import_rows_customer_fkey',
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }).onDelete('restrict'),
    check('member_import_rows_row_number_check', sql`${t.rowNumber} >= 2`),
    check('member_import_rows_state_check', sql`${t.state} IN ('ready', 'duplicate', 'error', 'skipped')`),
    check('member_import_rows_error_codes_check', sql`jsonb_typeof(${t.errorCodes}) = 'array'`),
    check('member_import_rows_duplicate_matches_check', sql`jsonb_typeof(${t.duplicateMatches}) = 'array'`),
    check('member_import_rows_selected_ready_check', sql`NOT ${t.selected} OR ${t.state} = 'ready'`),
    check('member_import_rows_outcome_check', sql`${t.outcome} IS NULL OR ${t.outcome} IN ('waiting', 'imported', 'refused', 'skipped')`),
    check('member_import_rows_refusal_reason_check', sql`${t.refusalReason} IS NULL OR ${t.refusalReason} IN ('DUPLICATE_MEMBER', 'DUPLICATE_ROW', 'INVALID_ROW')`),
    check('member_import_rows_refusal_outcome_check', sql`${t.outcome} IS NULL OR (${t.outcome} = 'refused') = (${t.refusalReason} IS NOT NULL)`),
    check('member_import_rows_customer_outcome_check', sql`${t.outcome} IS NULL OR (${t.outcome} = 'imported') = (${t.customerId} IS NOT NULL)`),
    unique('member_import_rows_draft_row_key').on(t.draftId, t.rowNumber),
    index('member_import_rows_draft_phone_idx').on(t.draftId, t.phone).where(sql`${t.phone} IS NOT NULL`),
    index('member_import_rows_draft_state_idx').on(t.draftId, t.state),
    uniqueIndex('member_import_rows_customer_link_idx').on(t.organizationId, t.customerId).where(sql`${t.customerId} IS NOT NULL`),
    index('member_import_rows_draft_outcome_idx').on(t.draftId, t.outcome, t.rowNumber),
  ],
);
