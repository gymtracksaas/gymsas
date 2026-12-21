import { sql } from 'drizzle-orm';
import { boolean, check, foreignKey, pgSchema, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';

import { staffRoles } from './staff-roles.schema.js';

export const announcements = pgSchema('app').table('announcements', {
  id: uuid('id').primaryKey(),
  organizationId: uuid('organization_id').notNull(),
  publicationKey: uuid('publication_key'),
  createdBy: uuid('created_by').notNull(),
  priority: text('priority', { enum: ['normal', 'important'] }).notNull(),
  title: text('title').notNull(),
  body: text('body').notNull(),
  publishedAt: timestamp('published_at', { withTimezone: true }).notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  targeted: boolean('targeted').notNull(),
  targetedRoles: boolean('targeted_roles').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
}, (t) => [unique('announcements_org_id_key').on(t.organizationId, t.id)]);

export const announcementRoles = pgSchema('app').table('announcement_roles', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull(),
  announcementId: uuid('announcement_id').notNull(),
  role: text('role', { enum: ['owner', 'manager'] }),
  customRoleId: uuid('custom_role_id'),
}, (t) => [
  check('announcement_roles_target_check', sql`(${t.role} IN ('owner', 'manager') AND ${t.customRoleId} IS NULL) OR (${t.role} IS NULL AND ${t.customRoleId} IS NOT NULL)`),
  foreignKey({
    name: 'announcement_roles_announcement_fkey',
    columns: [t.organizationId, t.announcementId],
    foreignColumns: [announcements.organizationId, announcements.id],
  }).onDelete('cascade'),
  foreignKey({
    name: 'announcement_roles_custom_role_fkey',
    columns: [t.organizationId, t.customRoleId],
    foreignColumns: [staffRoles.organizationId, staffRoles.id],
  }).onDelete('cascade'),
  uniqueIndex('announcement_roles_base_uidx').on(t.organizationId, t.announcementId, t.role).where(sql`${t.role} IS NOT NULL`),
  uniqueIndex('announcement_roles_custom_uidx').on(t.organizationId, t.announcementId, t.customRoleId).where(sql`${t.customRoleId} IS NOT NULL`),
]);
