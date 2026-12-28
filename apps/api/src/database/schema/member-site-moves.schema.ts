import { sql } from 'drizzle-orm';
import {
  bigint,
  check,
  foreignKey,
  index,
  pgSchema,
  timestamp,
  uuid,
} from 'drizzle-orm/pg-core';
import { customers } from './customers.schema.js';
import { sites } from './sites.schema.js';

export const memberSiteMoves = pgSchema('app').table(
  'member_site_moves',
  {
    id: bigint('id', { mode: 'bigint' }).primaryKey().generatedAlwaysAsIdentity(),
    organizationId: uuid('organization_id').notNull(),
    customerId: uuid('customer_id').notNull(),
    fromSiteId: uuid('from_site_id').notNull(),
    toSiteId: uuid('to_site_id').notNull(),
    movedAt: timestamp('moved_at', { withTimezone: true }).notNull(),
    movedByAuthUserId: uuid('moved_by_auth_user_id').notNull(),
  },
  (t) => [
    check('member_site_moves_sites_check', sql`${t.fromSiteId} <> ${t.toSiteId}`),
    foreignKey({
      name: 'member_site_moves_customer_fkey',
      columns: [t.organizationId, t.customerId],
      foreignColumns: [customers.organizationId, customers.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'member_site_moves_from_site_fkey',
      columns: [t.organizationId, t.fromSiteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    foreignKey({
      name: 'member_site_moves_to_site_fkey',
      columns: [t.organizationId, t.toSiteId],
      foreignColumns: [sites.organizationId, sites.id],
    }).onDelete('restrict'),
    index('member_site_moves_customer_idx').on(t.organizationId, t.customerId, t.id),
  ],
);
