import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  integer,
  pgSchema,
  primaryKey,
  text,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';

import { organizations } from './organizations.schema.js';

const priv = pgSchema('private');

export const staffCashPins = priv.table(
  'staff_cash_pins',
  {
    organizationId: uuid('organization_id')
      .notNull()
      .references(() => organizations.id, { onDelete: 'cascade' }),
    authUserId: uuid('auth_user_id').notNull(),
    failures: integer('failures').notNull().default(0),
    blockedUntil: timestamp('blocked_until', { withTimezone: true }),
  },
  (t) => [
    foreignKey({
      name: 'staff_cash_pins_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.organizationId, t.authUserId] }),
    check('staff_cash_pins_failures_check', sql`${t.failures} BETWEEN 0 AND 5`),
  ],
);

export const staffCashPinVerifiers = priv.table(
  'staff_cash_pin_verifiers',
  {
    organizationId: uuid('organization_id').notNull(),
    authUserId: uuid('auth_user_id').notNull(),
    verifier: text('verifier').notNull(),
  },
  (t) => [
    foreignKey({
      name: 'staff_cash_pin_verifiers_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('cascade'),
    foreignKey({
      name: 'staff_cash_pin_verifiers_pin_fkey',
      columns: [t.organizationId, t.authUserId],
      foreignColumns: [staffCashPins.organizationId, staffCashPins.authUserId],
    }).onDelete('cascade'),
    primaryKey({ columns: [t.organizationId, t.authUserId] }),
  ],
);
