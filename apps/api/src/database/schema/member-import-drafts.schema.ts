import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
  jsonb,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';
import { sites } from './sites.schema.js';

export const memberImportDraftStatuses = ['draft', 'importing', 'imported', 'cancelled', 'expired'] as const;

export const memberImportDrafts = pgSchema('app').table(
  'member_import_drafts',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    createdByAuthUserId: uuid('created_by_auth_user_id').notNull(),
    status: text('status').$type<(typeof memberImportDraftStatuses)[number]>().notNull().default('draft'),
    totalRows: integer('total_rows').notNull(),
    savedOnPurpose: boolean('saved_on_purpose').notNull().default(false),
    expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
    confirmedAt: timestamp('confirmed_at', { withTimezone: true }),
    previewCounts: jsonb('preview_counts').$type<Record<string, number>>().notNull().default({}),
    runToken: uuid('run_token'),
    runLeaseUntil: timestamp('run_lease_until', { withTimezone: true }),
    importedCount: integer('imported_count').notNull().default(0),
    refusedCount: integer('refused_count').notNull().default(0),
    skippedCount: integer('skipped_count').notNull().default(0),
    waitingCount: integer('waiting_count').notNull().default(0),
    lastSavedAt: timestamp('last_saved_at', { withTimezone: true }),
    undoStartedAt: timestamp('undo_started_at', { withTimezone: true }),
    undoneAt: timestamp('undone_at', { withTimezone: true }),
    undoRemovedCount: integer('undo_removed_count').notNull().default(0),
    undoKeptCount: integer('undo_kept_count').notNull().default(0),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'member_import_drafts_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'member_import_drafts_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    unique('member_import_drafts_org_id_key').on(t.organizationId, t.id),
    check('member_import_drafts_status_check', sql`${t.status} IN ('draft', 'importing', 'imported', 'cancelled', 'expired')`),
    check('member_import_drafts_total_rows_check', sql`${t.totalRows} BETWEEN 1 AND 2000`),
    check('member_import_drafts_preview_counts_check', sql`jsonb_typeof(${t.previewCounts}) = 'object'`),
    check('member_import_drafts_imported_count_check', sql`${t.importedCount} >= 0`),
    check('member_import_drafts_refused_count_check', sql`${t.refusedCount} >= 0`),
    check('member_import_drafts_skipped_count_check', sql`${t.skippedCount} >= 0`),
    check('member_import_drafts_waiting_count_check', sql`${t.waitingCount} >= 0`),
    check('member_import_drafts_run_lease_check', sql`(${t.runToken} IS NULL) = (${t.runLeaseUntil} IS NULL)`),
    check('member_import_drafts_undo_removed_count_check', sql`${t.undoRemovedCount} >= 0`),
    check('member_import_drafts_undo_kept_count_check', sql`${t.undoKeptCount} >= 0`),
    check('member_import_drafts_undo_started_check', sql`${t.undoneAt} IS NULL OR ${t.undoStartedAt} IS NOT NULL`),
    index('member_import_drafts_owner_idx').on(t.organizationId, t.createdByAuthUserId, t.status, t.expiresAt),
    index('member_import_drafts_expiry_idx').on(t.expiresAt),
    index('member_import_drafts_confirmed_idx').on(t.confirmedAt).where(sql`${t.confirmedAt} IS NOT NULL`),
  ],
);
