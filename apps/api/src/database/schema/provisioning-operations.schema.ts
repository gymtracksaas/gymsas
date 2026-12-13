import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Drizzle mapping for the GYM-78 private provisioning operation ledger.
 *
 * The table is the durable record of one approval attempt: the reserved
 * organization, the reserved Auth principal, the stage, the lease, the fence
 * and the credential-delivery handoff intent. It holds no credential material
 * and no applicant field.
 *
 * The mapping keeps the columns discoverable and typed for readers; it is not
 * a second migration history.
 */
const privateSchema = pgSchema('private');

export const provisioningOperations = privateSchema.table('provisioning_operations', {
  id: uuid('id').primaryKey(),
  applicationId: uuid('application_id'),
  manualOwnerName: text('manual_owner_name'),
  manualOwnerEmail: text('manual_owner_email'),
  claimedDecisionVersion: integer('claimed_decision_version').notNull(),
  organizationId: uuid('organization_id').notNull(),
  /**
   * The Auth principal id this operation reserved before the external call.
   * It is the immutable server-owned correlation that proves a principal was
   * created by this exact operation.
   */
  reservedPrincipalId: uuid('reserved_principal_id').notNull(),
  /**
   * The Auth principal that is proven to exist. It is written exactly once,
   * after the provider confirmed the reserved id.
   */
  authUserId: uuid('auth_user_id'),
  membershipId: uuid('membership_id'),
  status: text('status').notNull(),
  stage: text('stage').notNull(),
  attempt: integer('attempt').notNull().default(0),
  fence: integer('fence').notNull().default(0),
  leaseExpiresAt: timestamp('lease_expires_at', { withTimezone: true }),
  heldAt: timestamp('held_at', { withTimezone: true }),
  failureCode: text('failure_code'),
  credentialIntentStatus: text('credential_intent_status').notNull().default('not_started'),
  credentialIntentGeneration: integer('credential_intent_generation').notNull().default(1),
  credentialIntentAt: timestamp('credential_intent_at', { withTimezone: true }),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});
