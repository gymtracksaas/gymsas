import { validCalendarDate, validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { formatSiteDate } from "../../../lib/format.ts";

export const CLOSURES_PATH = "/dashboard/closures";
export const CLOSURE_PAGE_SIZE = 25;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ClosurePeriodDates = { startsOn: string; endsOnExclusive: string; dueDate: string };

export type ClosurePeriodChange = {
  periodId: string;
  before: ClosurePeriodDates;
  after: ClosurePeriodDates;
};

export type ClosurePreviewCandidate = {
  membershipId: string;
  name: string;
  memberCode: number;
  currentEndDate: string;
  lostDays: number;
  newEndDate: string;
};

export type ClosurePreview = {
  siteId: string;
  siteName: string;
  startsOn: string;
  endsOn: string;
  closureDays: number;
  concernedCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  candidates: ClosurePreviewCandidate[];
};

export type ClosureCandidate = {
  membershipId: string;
  memberId: string;
  name: string;
  firstName: string;
  phone: string | null;
  memberCode: number;
  currentEndDate: string;
  lostDays: number;
  newEndDate: string;
  alreadyExtended: boolean;
  extensionStatus: "active" | "undone" | null;
  extensionId: string | null;
};

export type Closure = {
  id: string;
  organizationId: string;
  siteId: string;
  siteName: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  createdAt: string;
  createdByAuthUserId: string;
};

export type ClosureDetail = {
  closure: Closure;
  closureDays: number;
  concernedCount: number;
  limit: number;
  offset: number;
  hasMore: boolean;
  activeExtensionCount: number;
  undoneExtensionCount: number;
  candidates: ClosureCandidate[];
};

export type ClosureListItem = {
  id: string;
  siteId: string;
  siteName: string;
  startsOn: string;
  endsOn: string;
  reason: string;
  closureDays: number;
  createdAt: string;
  activeExtensionCount: number;
  undoneExtensionCount: number;
};

export type ClosureList = {
  items: ClosureListItem[];
  limit: number;
  offset: number;
  hasMore: boolean;
};

export type ClosureExtension = {
  membershipId: string;
  extensionId: string;
  memberId: string;
  name?: string;
  beforeEndDate: string;
  afterEndDate: string;
  lostDays: number;
  periods: ClosurePeriodChange[];
};

export type ClosureExtendResult = {
  closureId: string;
  extendedCount: number;
  alreadyExtended: number;
  extended: ClosureExtension[];
  detail: ClosureDetail;
};

export type ClosureUndoResult = {
  closureId: string;
  restoredCount: number;
  skippedCount: number;
  restored: ClosureExtension[];
  skipped: Array<{ membershipId: string; memberId: string; extensionId: string; reason: string }>;
  detail: ClosureDetail;
};

function invalid(): never {
  throw new Error("Invalid closure response");
}

function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) invalid();
  return value as Record<string, unknown>;
}

function text(value: unknown): string {
  return typeof value === "string" ? value : invalid();
}

function uuid(value: unknown): string {
  return typeof value === "string" && UUID.test(value) ? value : invalid();
}

function date(value: unknown): string {
  return validCalendarDate(value) ? value : invalid();
}

function count(value: unknown): number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0 ? value : invalid();
}

function flag(value: unknown): boolean {
  return typeof value === "boolean" ? value : invalid();
}

function nullableText(value: unknown): string | null {
  return value === null ? null : text(value);
}

function array<T>(value: unknown, parse: (entry: unknown) => T, max = Number.POSITIVE_INFINITY): T[] {
  if (!Array.isArray(value) || value.length > max) invalid();
  return value.map(parse);
}

function range(startsOn: string, endsOn: string) {
  if (endsOn < startsOn) invalid();
  return { startsOn, endsOn };
}

function periodDates(value: unknown): ClosurePeriodDates {
  const row = record(value);
  return { startsOn: date(row.startsOn), endsOnExclusive: date(row.endsOnExclusive), dueDate: date(row.dueDate) };
}

function periodChange(value: unknown): ClosurePeriodChange {
  const row = record(value);
  return { periodId: uuid(row.periodId), before: periodDates(row.before), after: periodDates(row.after) };
}

function previewCandidate(value: unknown): ClosurePreviewCandidate {
  const row = record(value);
  return {
    membershipId: uuid(row.membershipId),
    name: text(row.name),
    memberCode: count(row.memberCode),
    currentEndDate: date(row.currentEndDate),
    lostDays: count(row.lostDays),
    newEndDate: date(row.newEndDate),
  };
}

function candidate(value: unknown): ClosureCandidate {
  const row = record(value);
  if (row.extensionStatus !== null && row.extensionStatus !== "active" && row.extensionStatus !== "undone") invalid();
  return {
    membershipId: uuid(row.membershipId),
    memberId: uuid(row.memberId),
    name: text(row.name),
    firstName: text(row.firstName),
    phone: nullableText(row.phone),
    memberCode: count(row.memberCode),
    currentEndDate: date(row.currentEndDate),
    lostDays: count(row.lostDays),
    newEndDate: date(row.newEndDate),
    alreadyExtended: flag(row.alreadyExtended),
    extensionStatus: row.extensionStatus,
    extensionId: row.extensionId === null ? null : uuid(row.extensionId),
  };
}

function closureItem(value: unknown): ClosureListItem {
  const row = record(value);
  const { startsOn, endsOn } = range(date(row.startsOn), date(row.endsOn));
  return {
    id: uuid(row.id),
    siteId: uuid(row.siteId),
    siteName: text(row.siteName),
    startsOn,
    endsOn,
    reason: text(row.reason),
    closureDays: count(row.closureDays),
    createdAt: validUtcTimestamp(row.createdAt) ? row.createdAt : invalid(),
    activeExtensionCount: count(row.activeExtensionCount),
    undoneExtensionCount: count(row.undoneExtensionCount),
  };
}

function closureDetail(value: unknown): ClosureDetail {
  const row = record(value);
  const closure = record(row.closure);
  const { startsOn, endsOn } = range(date(closure.startsOn), date(closure.endsOn));
  const limit = count(row.limit);
  const offset = count(row.offset);
  const candidates = array(row.candidates, candidate, 100);
  if (candidates.length > limit) invalid();
  return {
    closure: {
      id: uuid(closure.id),
      organizationId: uuid(closure.organizationId),
      siteId: uuid(closure.siteId),
      siteName: text(closure.siteName),
      startsOn,
      endsOn,
      reason: text(closure.reason),
      createdAt: validUtcTimestamp(closure.createdAt) ? closure.createdAt : invalid(),
      createdByAuthUserId: uuid(closure.createdByAuthUserId),
    },
    closureDays: count(row.closureDays),
    concernedCount: count(row.concernedCount),
    limit,
    offset,
    hasMore: flag(row.hasMore),
    activeExtensionCount: count(row.activeExtensionCount),
    undoneExtensionCount: count(row.undoneExtensionCount),
    candidates,
  };
}

function extension(value: unknown): ClosureExtension {
  const row = record(value);
  const parsed: ClosureExtension = {
    membershipId: uuid(row.membershipId),
    extensionId: uuid(row.extensionId),
    memberId: uuid(row.memberId),
    beforeEndDate: date(row.beforeEndDate),
    afterEndDate: date(row.afterEndDate),
    lostDays: count(row.lostDays),
    periods: array(row.periods, periodChange, 500),
  };
  if (typeof row.name === "string") parsed.name = row.name;
  return parsed;
}

export function closurePreviewResponse(value: unknown): ClosurePreview {
  const row = record(value);
  const { startsOn, endsOn } = range(date(row.startsOn), date(row.endsOn));
  const limit = count(row.limit);
  const offset = count(row.offset);
  const candidates = array(row.candidates, previewCandidate, 100);
  if (candidates.length > limit) invalid();
  return {
    siteId: uuid(row.siteId),
    siteName: text(row.siteName),
    startsOn,
    endsOn,
    closureDays: count(row.closureDays),
    concernedCount: count(row.concernedCount),
    limit,
    offset,
    hasMore: flag(row.hasMore),
    candidates,
  };
}

export function closureListResponse(value: unknown): ClosureList {
  const row = record(value);
  const limit = count(row.limit);
  const offset = count(row.offset);
  const items = array(row.items, closureItem, 100);
  if (items.length > limit) invalid();
  return { items, limit, offset, hasMore: flag(row.hasMore) };
}

export function closureDetailResponse(value: unknown): ClosureDetail {
  return closureDetail(value);
}

export function closureCreateResponse(value: unknown): ClosureDetail {
  return closureDetail(value);
}

export function closureExtendResponse(value: unknown): ClosureExtendResult {
  const row = record(value);
  return {
    closureId: uuid(row.closureId),
    extendedCount: count(row.extendedCount),
    alreadyExtended: count(row.alreadyExtended),
    extended: array(row.extended, extension),
    detail: closureDetail(row.detail),
  };
}

export function closureUndoResponse(value: unknown): ClosureUndoResult {
  const row = record(value);
  return {
    closureId: uuid(row.closureId),
    restoredCount: count(row.restoredCount),
    skippedCount: count(row.skippedCount),
    restored: array(row.restored, extension),
    skipped: array(row.skipped, (entry) => {
      const skip = record(entry);
      return {
        membershipId: uuid(skip.membershipId),
        memberId: uuid(skip.memberId),
        extensionId: uuid(skip.extensionId),
        reason: text(skip.reason),
      };
    }),
    detail: closureDetail(row.detail),
  };
}

export function closureSummaryFromDetail(detail: ClosureDetail): ClosureListItem {
  return {
    id: detail.closure.id,
    siteId: detail.closure.siteId,
    siteName: detail.closure.siteName,
    startsOn: detail.closure.startsOn,
    endsOn: detail.closure.endsOn,
    reason: detail.closure.reason,
    closureDays: detail.closureDays,
    createdAt: detail.closure.createdAt,
    activeExtensionCount: detail.activeExtensionCount,
    undoneExtensionCount: detail.undoneExtensionCount,
  };
}

export function closureDatesLabel(startsOn: string, endsOn: string): string {
  return startsOn === endsOn
    ? formatSiteDate(startsOn)
    : `du ${formatSiteDate(startsOn)} au ${formatSiteDate(endsOn)}`;
}

export function closureCountLabel(countValue: number): string {
  return `${countValue} ${countValue === 1 ? "jour" : "jours"}`;
}

export function memberCountLabel(countValue: number): string {
  return `${countValue} ${countValue === 1 ? "abonnement" : "abonnements"}`;
}
