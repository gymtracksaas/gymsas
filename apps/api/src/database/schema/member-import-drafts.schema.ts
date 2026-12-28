import { sql } from 'drizzle-orm';
import {
  boolean,
  check,
  foreignKey,
  index,
  integer,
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
    index('member_import_drafts_owner_idx').on(t.organizationId, t.createdByAuthUserId, t.status, t.expiresAt),
    index('member_import_drafts_expiry_idx').on(t.expiresAt),
  ],
);
