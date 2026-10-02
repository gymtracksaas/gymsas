import { pgSchema, jsonb, timestamp, text, uuid } from 'drizzle-orm/pg-core';

const privateSchema = pgSchema('private');

export const auditEvents = privateSchema.table('audit_events', {
  id: uuid('id').primaryKey().defaultRandom(),
  eventType: text('event_type').notNull(),
  actorAuthUserId: uuid('actor_auth_user_id'),
  organizationId: uuid('organization_id'),
  resourceType: text('resource_type'),
  resourceId: uuid('resource_id'),
  metadata: jsonb('metadata')
    .$type<Record<string, unknown>>()
    .notNull()
    .default({}),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
