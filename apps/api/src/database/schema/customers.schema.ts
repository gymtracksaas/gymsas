import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  integer,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';
import { sites } from './sites.schema.js';
import { memberImportDrafts } from './member-import-drafts.schema.js';

export const memberStatuses = ['active', 'inactive'] as const;
export const customers = pgSchema('app').table(
  'customers',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    siteId: uuid('site_id').notNull(),
    fullName: varchar('full_name', { length: 201 }).notNull(),
    firstName: varchar('first_name', { length: 100 }),
    lastName: varchar('last_name', { length: 100 }),
    phone: varchar('phone', { length: 30 }),
    email: varchar('email', { length: 255 }),
    status: text('status')
      .$type<(typeof memberStatuses)[number]>()
      .notNull()
      .default('active'),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    memberNumber: bigint('member_number', { mode: 'bigint' }).generatedAlwaysAsIdentity(),
    photoVersion: uuid('photo_version'),
    memberCode: integer('member_code').notNull(),
    archivedAt: timestamp('archived_at', { withTimezone: true }),
    importDraftId: uuid('import_draft_id'),
  },
  (t) => [
    foreignKey({
      name: 'customers_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
    unique('customers_member_number_key').on(t.memberNumber),
    unique('customers_organization_member_code_key').on(t.organizationId, t.memberCode),
    unique('customers_org_site_id_key').on(t.organizationId, t.siteId, t.id),
    unique('customers_organization_id_id_key').on(t.organizationId, t.id),
    foreignKey({
      name: 'customers_site_fkey',
      columns: [t.organizationId, t.siteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'customers_import_draft_fkey',
      columns: [t.organizationId, t.importDraftId],
      foreignColumns: [memberImportDrafts.organizationId, memberImportDrafts.id],
    }).onDelete('restrict'),
    check('customers_full_name_check', sql`btrim(${t.fullName}) <> ''`),
    check('customers_first_name_check', sql`${t.firstName} IS NULL OR btrim(${t.firstName}) <> ''`),
    check('customers_last_name_check', sql`${t.lastName} IS NULL OR btrim(${t.lastName}) <> ''`),
    check('customers_member_code_check', sql`${t.memberCode} >= 100`),
    check('customers_status_check', sql`${t.status} IN ('active', 'inactive')`),
    index('customers_active_limit_idx').on(t.organizationId).where(sql`${t.archivedAt} IS NULL`),
    index('customers_archived_idx').on(t.organizationId, t.id).where(sql`${t.archivedAt} IS NOT NULL`),
    index('customers_org_site_status_idx').on(
      t.organizationId,
      t.siteId,
      t.status,
    ),
    index('customers_org_site_created_at_idx').on(
      t.organizationId,
      t.siteId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('customers_org_created_at_idx').on(
      t.organizationId,
      t.createdAt.desc(),
      t.id.desc(),
    ),
    index('customers_org_phone_idx').on(t.organizationId, t.phone).where(sql`${t.phone} IS NOT NULL`),
    index('customers_import_draft_idx').on(t.organizationId, t.importDraftId, t.memberCode).where(sql`${t.importDraftId} IS NOT NULL`),
  ],
);
