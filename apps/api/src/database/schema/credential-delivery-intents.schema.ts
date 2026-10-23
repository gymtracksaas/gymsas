import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Drizzle mapping for the GYM-79 minimal credential delivery intents.
 *
 * One row per (identity, generation). The row carries an opaque attempt id, a
 * status, a lease and a fence — never a password, a token or a provider
 * response. The plaintext credential exists only inside the Auth call and the
 * one application mail message.
 */
const privateSchema = pgSchema('private');

export const credentialDeliveryIntents = privateSchema.table(
  'credential_delivery_intents',
  {
    id: uuid('id').primaryKey(),
    authUserId: uuid('auth_user_id').notNull(),
    generation: integer('generation').notNull(),
    organizationId: uuid('organization_id').notNull(),
    operationId: uuid('operation_id'),
    staffOperationId: uuid('staff_operation_id'),
    status: text('status').notNull(),
    attempt: integer('attempt').notNull().default(0),
    fence: integer('fence').notNull().default(0),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    failureCode: text('failure_code'),
    credentialsIssuedAt: timestamp('credentials_issued_at', {
      withTimezone: true,
    }),
    sentAt: timestamp('sent_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);
