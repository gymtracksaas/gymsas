import { sql } from 'drizzle-orm';
import { bigint, boolean, check, index, pgSchema, smallint, text, timestamp, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';

export const organizationFees = pgSchema('app').table('organization_fees', {
  id: uuid('id').primaryKey().defaultRandom(),
  organizationId: uuid('organization_id').notNull().references(() => organizations.id, { onDelete: 'cascade' }),
  name: text('name').notNull(),
  priceMinor: bigint('price_minor', { mode: 'bigint' }).notNull(),
  required: boolean('required').notNull().default(false),
  repeatable: boolean('repeatable').notNull().default(false),
  active: boolean('active').notNull().default(true),
  activeSlot: smallint('active_slot'),
  createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
}, t => [
  unique('organization_fees_org_id_key').on(t.organizationId, t.id),
  unique('organization_fees_active_slot_key').on(t.organizationId, t.activeSlot),
  check('organization_fees_name_check', sql`${t.name} = btrim(${t.name}) AND char_length(${t.name}) BETWEEN 1 AND 100`),
  check('organization_fees_price_check', sql`${t.priceMinor} BETWEEN 1 AND 999999999999`),
  check('organization_fees_slot_check', sql`(${t.active} AND ${t.activeSlot} IS NOT NULL AND ${t.activeSlot} BETWEEN 1 AND 20) OR (NOT ${t.active} AND ${t.activeSlot} IS NULL)`),
  uniqueIndex('organization_fees_active_name_key').on(t.organizationId, sql`lower(${t.name})`).where(sql`${t.active}`),
  index('organization_fees_list_idx').on(t.organizationId, t.active.desc(), t.createdAt.desc(), t.id.desc()),
]);
