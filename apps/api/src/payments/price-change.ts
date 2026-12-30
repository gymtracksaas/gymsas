import { sql } from 'drizzle-orm';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import type { CustomerPermissionCoGrant } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { trimmedText } from '../customer-domain/validation/scalars.js';
import { payments } from '../database/schema/index.js';
import { minorUnits } from './quote.js';

export type PriceChange = { price: string; reason: string };
export type PaidPrices = { originalMinor: string; finalMinor: string };

export const priceChangeCoGrant: CustomerPermissionCoGrant = {
  resource: 'memberships', permission: 'payments.price.change',
};

export function priceChangeInput(body: Record<string, unknown>, originalMinor: bigint): { priceChange?: PriceChange } {
  if (body.priceChange === undefined) return {};
  if (originalMinor === 0n) invalidRequest();
  const { price, reason } = bodyRecord(body.priceChange, ['price', 'reason']);
  if (typeof price !== 'string' || !/^(0|[1-9]\d{0,9})\.\d{2}$/.test(price)
    || minorUnits(price) === 0n || minorUnits(price) === originalMinor) {
    throw new CustomerDomainError('PRICE_CHANGE_INVALID');
  }
  if (reason === undefined || (typeof reason === 'string' && reason.trim() === '')) {
    throw new CustomerDomainError('PRICE_CHANGE_REASON_REQUIRED');
  }
  return { priceChange: { price, reason: trimmedText(reason, 500) } };
}

export function paidPricesColumn() {
  return sql<PaidPrices | null>`CASE WHEN ${payments}.original_price_minor IS NOT NULL THEN jsonb_build_object(
    'originalMinor', ${payments}.original_price_minor::text, 'finalMinor', ${payments}.changed_price_minor::text
  ) END`;
}
