import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Drizzle mapping for the GYM-79 identity-level credential gate.
 *
 * The table is read live by the API's single JWT choke point and written only
 * by the credential completion and Admin reissue paths. It holds no credential
 * material: `generation`, the 72-hour window and the `invalid_before` cutoff
 * are the whole state.
 *
 * The mapping keeps the columns discoverable and typed for readers; it is not
 * a second migration history.
 */
const privateSchema = pgSchema('private');

export const credentialGates = privateSchema.table('credential_gates', {
  authUserId: uuid('auth_user_id').primaryKey(),
  generation: integer('generation').notNull(),
  state: text('state').notNull(),
  organizationId: uuid('organization_id').notNull(),
  operationId: uuid('operation_id'),
  staffOperationId: uuid('staff_operation_id'),
  issuedAt: timestamp('issued_at', { withTimezone: true }).notNull(),
  expiresAt: timestamp('expires_at', { withTimezone: true }).notNull(),
  invalidBefore: timestamp('invalid_before', { withTimezone: true }).notNull(),
  completedAt: timestamp('completed_at', { withTimezone: true }),
  revokedAt: timestamp('revoked_at', { withTimezone: true }),
  mutationId: uuid('mutation_id'),
  mutationKind: text('mutation_kind'),
  mutationStatus: text('mutation_status'),
  mutationGeneration: integer('mutation_generation'),
  createdAt: timestamp('created_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true })
    .notNull()
    .defaultNow(),
});
