import { sql } from 'drizzle-orm';
import { bigint, boolean, check, pgSchema, text, uuid } from 'drizzle-orm/pg-core';
import { organizations } from './organizations.schema.js';

export const organizationInsuranceSettings = pgSchema('app').table('organization_insurance_settings', {
  organizationId: uuid('organization_id').primaryKey().references(() => organizations.id, { onDelete: 'cascade' }),
  enabled: boolean('enabled').notNull().default(false),
  kind: text('kind').$type<'once' | 'yearly' | 'calendar'>().notNull().default('once'),
  priceMinor: bigint('price_minor', { mode: 'bigint' }),
  required: boolean('required').notNull().default(false),
}, (t) => [
  check('insurance_kind_check', sql`${t.kind} IN ('once', 'yearly', 'calendar')`),
  check('insurance_price_check', sql`(${t.priceMinor} IS NULL AND NOT ${t.enabled}) OR (${t.priceMinor} IS NOT NULL AND ${t.priceMinor} BETWEEN 1 AND 999999999999)`),
]);
