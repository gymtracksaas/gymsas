import { bodyRecord, required } from '../customer-domain/validation/body.js';
import {
  pagination,
  queryRecord,
} from '../customer-domain/validation/query.js';
import {
  date,
  enumValue,
  trimmedText,
  uuid,
} from '../customer-domain/validation/scalars.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';

export const paymentStates = [
  'paid',
  'unpaid',
  'overdue',
  'exempt',
  'cancelled',
] as const;
export type PaymentState = (typeof paymentStates)[number];

export function idempotencyKey(value: unknown): string {
  if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{16,200}$/.test(value))
    invalidRequest();
  return value;
}

export function moneyMinor(value: unknown): string {
  if (typeof value !== 'string' || !/^[1-9]\d{0,18}$/.test(value))
    invalidRequest();
  if (BigInt(value) > 9223372036854775807n) invalidRequest();
  return value;
}

export function instant(value: unknown): string {
  if (
    typeof value !== 'string' ||
    !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
  )
    invalidRequest();
  date(value.slice(0, 10));
  const parsed = new Date(value);
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString() !== value)
    invalidRequest();
  return value;
}

export function createPeriod(value: unknown) {
  const body = bodyRecord(value, [
    'membershipId',
    'periodIndex',
    'exemptReason',
  ]);
  required(body, ['membershipId', 'periodIndex']);
  const periodIndex = body.periodIndex;
  if (
    typeof periodIndex !== 'number' ||
    !Number.isInteger(periodIndex) ||
    periodIndex < 0 ||
    periodIndex > 10000
  )
    invalidRequest();
  return {
    membershipId: uuid(body.membershipId),
    periodIndex,
    exemptReason:
      body.exemptReason === undefined
        ? null
        : trimmedText(body.exemptReason, 500),
  };
}
export type CreatePeriod = ReturnType<typeof createPeriod>;

export function createPayment(value: unknown) {
  const body = bodyRecord(value, [
    'periodId',
    'amountMinor',
    'currency',
    'method',
    'receivedAt',
    'backdateReason',
  ]);
  required(body, ['periodId', 'amountMinor', 'currency', 'method']);
  return {
    periodId: uuid(body.periodId),
    amountMinor: moneyMinor(body.amountMinor),
    currency: enumValue(['MAD'] as const)(body.currency),
    method: enumValue(['cash'] as const)(body.method),
    receivedAt: body.receivedAt === undefined ? null : instant(body.receivedAt),
    backdateReason:
      body.backdateReason === undefined
        ? null
        : trimmedText(body.backdateReason, 500),
  };
}
export type CreatePayment = ReturnType<typeof createPayment>;

export function reversePayment(value: unknown) {
  const body = bodyRecord(value, ['reason']);
  required(body, ['reason']);
  return { reason: trimmedText(body.reason, 500) };
}

export function financialQuery(value: unknown) {
  const query = queryRecord(value, [
    'limit',
    'offset',
    'siteId',
    'memberId',
    'membershipId',
    'periodId',
    'state',
    'dateFrom',
    'dateTo',
  ]);
  const dateFrom =
    query.dateFrom === undefined ? undefined : date(query.dateFrom);
  const dateTo = query.dateTo === undefined ? undefined : date(query.dateTo);
  if (dateFrom !== undefined && dateTo !== undefined && dateFrom > dateTo)
    invalidRequest();
  return {
    ...pagination(query),
    siteId: query.siteId === undefined ? undefined : uuid(query.siteId),
    memberId: query.memberId === undefined ? undefined : uuid(query.memberId),
    membershipId:
      query.membershipId === undefined ? undefined : uuid(query.membershipId),
    periodId: query.periodId === undefined ? undefined : uuid(query.periodId),
    state:
      query.state === undefined
        ? undefined
        : enumValue(paymentStates)(query.state),
    dateFrom,
    dateTo,
  };
}
export type FinancialQuery = {
  limit: number;
  offset: number;
  siteId?: string;
  memberId?: string;
  membershipId?: string;
  periodId?: string;
  state?: PaymentState;
  dateFrom?: string;
  dateTo?: string;
};
