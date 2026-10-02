import { pgSchema, timestamp, uuid, varchar, text } from 'drizzle-orm/pg-core';
import { organizations } from '../database/schema/organizations.schema.js';

const privateSchema = pgSchema('private');

export const staffInvitations = privateSchema.table('staff_invitations', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id')
    .notNull()
    .references(() => organizations.id),
  targetEmail: varchar('target_email', { length: 255 }).notNull(),
  targetRole: text('target_role').notNull(),
  tokenHash: text('token_hash').notNull(),
  issuedByAuthUserId: uuid('issued_by_auth_user_id').notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  consumedAt: timestamp('consumed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull(),
});
