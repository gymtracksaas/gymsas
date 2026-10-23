import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

const privateSchema = pgSchema('private');

/** Secret-free reservation/reconciliation ledger for Owner-created staff. */
export const staffProvisioningOperations = privateSchema.table(
  'staff_provisioning_operations',
  {
    id: uuid('id').primaryKey(),
    organizationId: uuid('organization_id').notNull(),
    actorAuthUserId: uuid('actor_auth_user_id').notNull(),
    reservedPrincipalId: uuid('reserved_principal_id').notNull(),
    authUserId: uuid('auth_user_id'),
    idempotencyKeyHash: text('idempotency_key_hash').notNull(),
    requestFingerprint: text('request_fingerprint').notNull(),
    displayName: text('display_name').notNull(),
    contactEmail: text('contact_email').notNull(),
    customRoleId: uuid('custom_role_id').notNull(),
    siteIds: uuid('site_ids').array().notNull(),
    status: text('status').notNull(),
    attempt: integer('attempt').notNull().default(0),
    fence: integer('fence').notNull().default(0),
    leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
    failureCode: text('failure_code'),
    credentialGeneration: integer('credential_generation').notNull().default(1),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
);
