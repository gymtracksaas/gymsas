import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgSchema,
  text,
  timestamp,
  unique,
  uuid,
} from 'drizzle-orm/pg-core';
import { payments } from './payments.schema.js';

export const paymentReversals = pgSchema('app').table(
  'payment_reversals',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    reversedByAuthUserId: uuid('reversed_by_auth_user_id').notNull(),
    reason: text('reason').notNull(),
    reversedAt: timestamp('reversed_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'payment_reversals_payment_fkey',
      columns: [t.organizationId, t.paymentId],
      foreignColumns: [payments.organizationId, payments.id],
    }).onDelete('restrict'),
    unique('payment_reversals_payment_unique').on(t.organizationId, t.paymentId),
    index('payment_reversals_actor_idx').on(
      t.organizationId,
      t.reversedByAuthUserId,
      t.reversedAt,
    ),
    index('payment_reversals_org_reversed_at_idx').on(
      t.organizationId,
      t.reversedAt,
    ),
    check('payment_reversals_reason_check', sql`btrim(${t.reason}) <> ''`),
  ],
);
