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

const paymentStates = [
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

export function quoteVersion(value: unknown): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== 'string' || !/^[0-9a-f]{64}$/.test(value)) invalidRequest();
  return value;
}

function instant(value: unknown): string {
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

const financialQueryKeys = [
  'limit',
  'offset',
  'siteId',
  'memberId',
  'membershipId',
  'periodId',
  'state',
  'dateFrom',
  'dateTo',
] as const;

const paymentQueryKeys = [
  ...financialQueryKeys,
  'afterId',
  'beforeId',
  'reversal',
  'recordedByAuthUserId',
  'receivedFrom',
  'receivedTo',
  'view',
] as const;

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

export type PaymentQuery = FinancialQuery & {
  afterId?: string;
  beforeId?: string;
  reversal?: 'active' | 'reversed';
  recordedByAuthUserId?: string;
  receivedFrom?: string;
  receivedTo?: string;
  view?: 'ledger';
};

function parseFinancialQuery(query: Record<string, string>): FinancialQuery {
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

export function financialQuery(value: unknown): FinancialQuery {
  return parseFinancialQuery(queryRecord(value, financialQueryKeys));
}

export function paymentsQuery(value: unknown): PaymentQuery {
  const query = queryRecord(value, paymentQueryKeys);
  const receivedFrom =
    query.receivedFrom === undefined ? undefined : date(query.receivedFrom);
  const receivedTo =
    query.receivedTo === undefined ? undefined : date(query.receivedTo);
  if (
    receivedFrom !== undefined &&
    receivedTo !== undefined &&
    receivedFrom > receivedTo
  )
    invalidRequest();
  const financial = parseFinancialQuery(query);
  const cursor = query.afterId !== undefined || query.beforeId !== undefined;
  if ((cursor || query.reversal !== undefined) && query.view !== 'ledger') invalidRequest();
  if (cursor && (financial.offset !== 0 || (query.afterId !== undefined && query.beforeId !== undefined))) invalidRequest();
  return {
    ...financial,
    ...(query.afterId === undefined ? {} : { afterId: uuid(query.afterId) }),
    ...(query.beforeId === undefined ? {} : { beforeId: uuid(query.beforeId) }),
    ...(query.reversal === undefined ? {} : { reversal: enumValue(['active', 'reversed'] as const)(query.reversal) }),
    recordedByAuthUserId:
      query.recordedByAuthUserId === undefined
        ? undefined
        : uuid(query.recordedByAuthUserId),
    receivedFrom,
    receivedTo,
    view:
      query.view === undefined
        ? undefined
        : enumValue(['ledger'] as const)(query.view),
  };
}
