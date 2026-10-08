import { foreignKey, pgSchema, timestamp, unique, uuid } from 'drizzle-orm/pg-core';
import { payments } from './payments.schema.js';

export const periodSettlements = pgSchema('app').table(
  'period_settlements',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    membershipPeriodId: uuid('membership_period_id').notNull(),
    paymentId: uuid('payment_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'period_settlements_payment_fkey',
      columns: [t.organizationId, t.membershipPeriodId, t.paymentId],
      foreignColumns: [
        payments.organizationId,
        payments.membershipPeriodId,
        payments.id,
      ],
    }).onDelete('restrict'),
    unique('period_settlements_period_unique').on(
      t.organizationId,
      t.membershipPeriodId,
    ),
    unique('period_settlements_payment_unique').on(
      t.organizationId,
      t.paymentId,
    ),
  ],
);
