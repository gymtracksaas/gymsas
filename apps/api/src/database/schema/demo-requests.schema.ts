import { integer, pgSchema, text, timestamp, uuid } from 'drizzle-orm/pg-core';

/**
 * Drizzle mapping for the GYM-76 private tables.
 *
 * The API writes them with explicit SQL (the idempotent upsert and quota
 * counter need `ON CONFLICT`/`CASE` expressions the query builder does not
 * express clearly). These mappings keep the columns discoverable and typed for
 * readers and future GYM-77/78 work; they are not a second migration history.
 */
const privateSchema = pgSchema('private');

export const demoRequests = privateSchema.table('demo_requests', {
  id: uuid('id').primaryKey().defaultRandom(),
  fullName: text('full_name').notNull(),
  email: text('email').notNull(),
  phone: text('phone').notNull(),
  gymName: text('gym_name').notNull(),
  status: text('status').notNull().default('pending'),
  decisionVersion: integer('decision_version').notNull().default(0),
  decidedAt: timestamp('decided_at', { withTimezone: true }),
  decidedByAuthUserId: uuid('decided_by_auth_user_id'),
  idempotencyKeyHash: text('idempotency_key_hash').notNull(),
  requestFingerprint: text('request_fingerprint').notNull(),
  submittedAt: timestamp('submitted_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const demoRequestRateLimits = privateSchema.table('demo_request_rate_limits', {
  bucketKey: text('bucket_key').primaryKey(),
  windowStartedAt: timestamp('window_started_at', { withTimezone: true }).notNull().defaultNow(),
  requestCount: integer('request_count').notNull().default(0),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

/**
 * The technical receipt of a public Book a Demo submission.
 *
 * It holds the digest of the client idempotency key and the digest of the
 * normalized body, and nothing else: no applicant field and no decision state.
 * Keeping the public receipt read on this relation is what lets the applicant
 * table expose its PII columns to the Platform Admin boundary only — a column
 * privilege is table-wide while a policy only filters rows.
 */
export const demoRequestReceipts = privateSchema.table('demo_request_receipts', {
  idempotencyKeyHash: text('idempotency_key_hash').primaryKey(),
  requestFingerprint: text('request_fingerprint').notNull(),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
});
