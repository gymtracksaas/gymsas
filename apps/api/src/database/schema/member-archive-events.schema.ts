import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.schema.js';

export const memberArchiveEvents = pgSchema('app').table(
  'member_archive_events',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid('organization_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    action: text('action').$type<'archived' | 'returned'>().notNull(),
    origin: text('origin').$type<'manual' | 'automatic'>().notNull(),
    occurredAt: timestamp('occurred_at', { withTimezone: true }).notNull(),
    actorAuthUserId: uuid('actor_auth_user_id'),
  },
  (t) => [
    check('member_archive_events_action_check', sql`${t.action} IN ('archived', 'returned')`),
    check('member_archive_events_origin_check', sql`${t.origin} IN ('manual', 'automatic')`),
    check('member_archive_events_actor_check', sql`(${t.origin} = 'manual') = (${t.actorAuthUserId} IS NOT NULL)`),
    foreignKey({
      name: 'member_archive_events_customer_fkey',
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }).onDelete('restrict'),
    index('member_archive_events_customer_idx').on(t.organizationId, t.customerId, t.id),
    index('member_archive_events_automatic_org_idx')
      .on(t.organizationId, t.occurredAt.desc(), t.id.desc())
      .where(sql`${t.origin} = 'automatic'`),
  ],
);
