import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { moneyMinor } from './validation.js';

export function nonnegativeMinor(value: unknown): string {
  return value === '0' ? '0' : moneyMinor(value);
}

type CashSessionBase = { id: string; siteId: string; openedAt: string; openingMinor: string };
export type CashSessionResult =
  | { state: 'empty'; openingMinor: string }
  | ({ state: 'open' } & CashSessionBase)
  | ({ state: 'counted' | 'closed'; countedMinor: string; expectedMinor: string; differenceMinor: string;
      countedAt: string; closedAt: string | null; note: string | null } & CashSessionBase);

function field(row: Record<string, unknown>, key: string): string {
  const value = row[key];
  if (typeof value !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
  return value;
}
function nullable(row: Record<string, unknown>, key: string): string | null {
  return row[key] === null ? null : field(row, key);
}

export function cashSessionResult(raw: unknown): CashSessionResult {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new CustomerDomainError('INTERNAL_ERROR');
  const row = raw as Record<string, unknown>;
  if (row.state === 'denied') throw new CustomerDomainError('FORBIDDEN');
  if (row.state === 'conflict') throw new CustomerDomainError('BUSINESS_CONFLICT');
  const openingMinor = field(row, 'openingMinor');
  if (row.state === 'empty') return { state: 'empty', openingMinor };
  const common = { id: field(row, 'id'), siteId: field(row, 'siteId'), openedAt: field(row, 'openedAt'), openingMinor };
  if (row.state === 'open') return { state: 'open', ...common };
  if (row.state !== 'counted' && row.state !== 'closed') throw new CustomerDomainError('INTERNAL_ERROR');
  return {
    state: row.state, ...common,
    countedMinor: field(row, 'countedMinor'), expectedMinor: field(row, 'expectedMinor'),
    differenceMinor: field(row, 'differenceMinor'), countedAt: field(row, 'countedAt'),
    closedAt: nullable(row, 'closedAt'), note: nullable(row, 'note'),
  };
}
