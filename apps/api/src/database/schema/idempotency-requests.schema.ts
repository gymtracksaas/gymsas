import { sql } from 'drizzle-orm';
import {
  check,
  foreignKey,
  index,
  pgSchema,
  timestamp,
  unique,
  uuid,
  varchar,
} from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';

export const idempotencyRequests = pgSchema('private').table(
  'idempotency_requests',
  {
    id: uuid('id').primaryKey().defaultRandom(),
    organizationId: uuid('organization_id').notNull(),
    actorAuthUserId: uuid('actor_auth_user_id').notNull(),
    operation: varchar('operation', { length: 100 }).notNull(),
    idempotencyKey: varchar('idempotency_key', { length: 200 }).notNull(),
    requestHash: varchar('request_hash', { length: 64 }).notNull(),
    resourceType: varchar('resource_type', { length: 100 }).notNull(),
    resourceId: uuid('resource_id').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true })
      .notNull()
      .defaultNow(),
  },
  (t) => [
    foreignKey({
      name: 'idempotency_requests_organization_id_fkey',
      columns: [t.organizationId],
      foreignColumns: [organizations.id],
    }).onDelete('restrict'),
    unique('idempotency_requests_business_key').on(
      t.organizationId,
      t.actorAuthUserId,
      t.operation,
      t.idempotencyKey,
    ),
    index('idempotency_requests_resource_idx').on(
      t.organizationId,
      t.resourceType,
      t.resourceId,
    ),
    check('idempotency_requests_operation_check', sql`btrim(${t.operation}) <> ''`),
    check(
      'idempotency_requests_key_check',
      sql`btrim(${t.idempotencyKey}) <> ''`,
    ),
    check(
      'idempotency_requests_hash_check',
      sql`${t.requestHash} ~ '^[0-9a-f]{64}$'`,
    ),
    check(
      'idempotency_requests_resource_type_check',
      sql`btrim(${t.resourceType}) <> ''`,
    ),
  ],
);
