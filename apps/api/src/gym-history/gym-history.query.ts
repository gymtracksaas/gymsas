import { historyCategories, type HistoryCategory } from '../admin-provisioning/admin-audit.service.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import {
  displayedMemberNumber,
  memberCodeTerm,
  queryRecord,
  rawCustomerQuery,
} from '../customer-domain/validation/query.js';
import { date, dateRange, enumValue, uuid } from '../customer-domain/validation/scalars.js';

const DEFAULT_LIMIT = 25;
const MAX_LIMIT = 50;

const queryKeys = [
  'limit',
  'siteId',
  'actorAuthUserId',
  'category',
  'from',
  'to',
  'member',
  'afterId',
  'beforeId',
] as const;

export type HistoryMember = { code: number } | { number: bigint };

export type HistoryQuery = {
  limit: number;
  siteId?: string;
  actorAuthUserId?: string;
  category?: HistoryCategory;
  from?: string;
  to?: string;
  member?: HistoryMember;
  afterId?: string;
  beforeId?: string;
};

function pageLimit(value: string | undefined): number {
  if (value === undefined) return DEFAULT_LIMIT;
  if (!/^[1-9][0-9]?$/.test(value) || Number(value) > MAX_LIMIT) invalidRequest();
  return Number(value);
}

function historyMember(term: string): HistoryMember {
  const code = memberCodeTerm(term);
  if (code !== undefined) return { code };
  const number = displayedMemberNumber(term);
  if (number === undefined) invalidRequest();
  return { number };
}

function optional<T>(value: string | undefined, parse: (value: string) => T): T | undefined {
  return value === undefined ? undefined : parse(value);
}

export function historyQuery(originalUrl: string): HistoryQuery {
  const record = queryRecord(rawCustomerQuery(originalUrl), queryKeys);
  const from = optional(record.from, date);
  const to = optional(record.to, date);
  if (from !== undefined && to !== undefined) dateRange(from, to);
  const afterId = optional(record.afterId, uuid);
  const beforeId = optional(record.beforeId, uuid);
  if (afterId !== undefined && beforeId !== undefined) invalidRequest();
  return {
    limit: pageLimit(record.limit),
    siteId: optional(record.siteId, uuid),
    actorAuthUserId: optional(record.actorAuthUserId, uuid),
    category: optional(record.category, enumValue(historyCategories)),
    from,
    to,
    member: optional(record.member, historyMember),
    afterId,
    beforeId,
  };
}
