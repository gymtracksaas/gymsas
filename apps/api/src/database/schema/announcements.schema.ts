import { boolean, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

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
  audienceKind: text('audience_kind', { enum: ['roles', 'people'] }),
  expiresAt: timestamp('expires_at', { withTimezone: true }),
  withdrawnAt: timestamp('withdrawn_at', { withTimezone: true }),
});
