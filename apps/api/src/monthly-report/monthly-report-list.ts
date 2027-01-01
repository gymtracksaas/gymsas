import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { ReportSource } from './monthly-report.js';

export const REPORT_LIST_SIZE = 50;

const numbers: Record<string, { metrics: string[]; sources?: ReportSource[]; item?: 'id' | 'reason' }> = {
  collected: { metrics: ['paid', 'cancelled'] },
  memberships: { metrics: ['membership_money'], item: 'id' },
  insurance: { metrics: ['insurance'], sources: ['insurance'] },
  fees: { metrics: ['fee'], sources: ['fees'], item: 'id' },
  offers: { metrics: ['offer'], sources: ['offers'], item: 'id' },
  'cash-returned': { metrics: ['cash_returned'], sources: ['cash_returns'] },
  'cash-to-return': { metrics: ['cash_due'], sources: ['cash_returns'] },
  unpaid: { metrics: ['unpaid'], sources: ['unpaid'] },
  'unpaid-archived': { metrics: ['unpaid_archived'], sources: ['unpaid', 'archives'] },
  registrations: { metrics: ['registration'] },
  'imported-members': { metrics: ['registration_imported'] },
  renewals: { metrics: ['renewal'] },
  plans: { metrics: ['plan'], item: 'id' },
  returns: { metrics: ['return'], sources: ['archives'] },
  departures: { metrics: ['departure'], sources: ['departures'], item: 'reason' },
  'automatic-archives': { metrics: ['archive_automatic'], sources: ['archives'] },
  'cash-differences': { metrics: ['cash_difference'], sources: ['cash_sessions'] },
};
const reasons = ['price', 'moved', 'no_time', 'other_gym', 'personal', 'other', 'unspecified'];

export type ReportListQuery = { number?: unknown; siteId?: unknown; item?: unknown; offset?: unknown };

export function reportListInput(query: ReportListQuery) {
  const number = typeof query.number === 'string' && Object.hasOwn(numbers, query.number) ? numbers[query.number] : undefined;
  if (!number) invalidRequest();
  const offset = query.offset === undefined ? 0 : Number(query.offset);
  if (typeof query.offset === 'object' || !Number.isSafeInteger(offset) || offset < 0 || offset > 1_000_000) invalidRequest();
  return {
    metrics: number.metrics,
    sources: number.sources ?? [],
    siteId: query.siteId === undefined ? null : uuid(query.siteId),
    item: query.item === undefined ? null : reportItem(number.item, query.item),
    offset,
  };
}

function reportItem(kind: 'id' | 'reason' | undefined, raw: unknown): string {
  if (kind === 'id') return uuid(raw);
  const reason = kind === 'reason' ? reasons.find((value) => value === raw) : undefined;
  if (!reason) invalidRequest();
  return reason;
}
