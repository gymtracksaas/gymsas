import { sql } from 'drizzle-orm';
import { customers } from '../../database/schema/customers.schema.js';

export function formatMemberNumber(value: bigint | number | string): string {
  const digits = String(value);
  return digits.startsWith('GT-') ? digits : `GT-${digits.padStart(6, '0')}`;
}

export const memberNumberSql = sql<string>`'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0')`;

export const memberCodeSql = sql<string>`${customers.memberCode}::text`;
