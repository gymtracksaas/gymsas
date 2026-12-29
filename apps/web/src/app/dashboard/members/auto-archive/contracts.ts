import { validCalendarDate, validUtcTimestamp } from "../../../../lib/api/timestamp.ts";
import { formatSiteDate } from "../../../../lib/format.ts";
import { parseMemberCode } from "../../../../lib/member-code.ts";
import type { CustomerFailure, ResponseValidator } from "@/lib/api/customer-api";
import { memberFailureMessage } from "../contracts.ts";

export const AUTO_ARCHIVE_PATH = "/dashboard/members/auto-archive";
export const AUTO_ARCHIVE_LIMIT = 25;
export const AUTO_ARCHIVE_CONFLICT_MESSAGE = "Ce membre n’est plus dans la liste : il a été renouvelé, gardé ou archivé.";
export const AUTO_ARCHIVE_UNCERTAIN_MESSAGE = "Nous n’avons pas pu confirmer si le membre a été gardé. Réessayez : la demande ne sera enregistrée qu’une fois.";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const REASONS = ["coverage_ended", "never_subscribed", "returned", "kept"] as const;

export type AutoArchiveReason = (typeof REASONS)[number];
export type AutoArchiveView = "upcoming" | "archived";

export interface AutoArchiveUpcomingItem {
  memberId: string;
  fullName: string;
  memberCode: string;
  siteId: string;
  archiveOn: string;
  since: string;
  reason: AutoArchiveReason;
}

export interface AutoArchiveUpcomingPage {
  total: number;
  nextCursor: string | null;
  items: AutoArchiveUpcomingItem[];
}

export interface AutoArchiveArchivedItem {
  memberId: string;
  fullName: string;
  memberCode: string;
  siteId: string;
  archivedAt: string;
  stillArchived: boolean;
}

export interface AutoArchiveArchivedPage {
  nextCursor: string | null;
  items: AutoArchiveArchivedItem[];
}

export interface AutoArchiveKeepResponse {
  memberId: string;
  keptUntil: string;
}

export type AutoArchivePageData =
  | { view: "upcoming"; page: AutoArchiveUpcomingPage }
  | { view: "archived"; page: AutoArchiveArchivedPage };

export type KeepAutoArchiveMemberResult =
  | { ok: true; keptUntil: string }
  | { ok: false; message: string; conflict?: true; outcomeUnknown?: true };

export interface AutoArchiveSearchParams {
  organization?: string | string[];
  view?: string | string[];
  date?: string | string[];
  after?: string | string[];
}

export interface AutoArchiveQuery {
  view: AutoArchiveView;
  date: string | null;
  after: string | null;
}

function record(value: unknown, message: string): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

function uuid(value: unknown, message: string): string {
  if (typeof value !== "string" || !UUID.test(value)) throw new Error(message);
  return value;
}

function fullName(value: unknown, message: string): string {
  if (typeof value !== "string" || !value.trim()) throw new Error(message);
  return value;
}

function code(value: unknown, message: string): string {
  const parsed = parseMemberCode(value);
  if (!parsed) throw new Error(message);
  return parsed;
}

function calendarDate(value: unknown, message: string): string {
  if (!validCalendarDate(value)) throw new Error(message);
  return value;
}

function cursor(value: unknown, message: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || value.length === 0 || value.length > 200) throw new Error(message);
  return value;
}

function reason(value: unknown): AutoArchiveReason {
  const known = REASONS.find((entry) => entry === value);
  if (!known) throw new Error("Invalid auto archive reason");
  return known;
}

function parseUpcomingItem(value: unknown): AutoArchiveUpcomingItem {
  const row = record(value, "Invalid auto archive item");
  return {
    memberId: uuid(row.memberId, "Invalid auto archive item"),
    fullName: fullName(row.fullName, "Invalid auto archive item"),
    memberCode: code(row.memberCode, "Invalid auto archive item"),
    siteId: uuid(row.siteId, "Invalid auto archive item"),
    archiveOn: calendarDate(row.archiveOn, "Invalid auto archive item"),
    since: calendarDate(row.since, "Invalid auto archive item"),
    reason: reason(row.reason),
  };
}

function parseArchivedItem(value: unknown): AutoArchiveArchivedItem {
  const row = record(value, "Invalid auto archive item");
  const archivedAt = row.archivedAt;
  const stillArchived = row.stillArchived;
  if (!validUtcTimestamp(archivedAt)) throw new Error("Invalid auto archive item");
  if (typeof stillArchived !== "boolean") throw new Error("Invalid auto archive item");
  return {
    memberId: uuid(row.memberId, "Invalid auto archive item"),
    fullName: fullName(row.fullName, "Invalid auto archive item"),
    memberCode: code(row.memberCode, "Invalid auto archive item"),
    siteId: uuid(row.siteId, "Invalid auto archive item"),
    archivedAt,
    stillArchived,
  };
}

function parseItems<T>(value: unknown, parse: (item: unknown) => T, limit: number, message: string): T[] {
  if (!Array.isArray(value) || value.length > limit) throw new Error(message);
  return value.map(parse);
}

export function autoArchiveUpcomingValidator(limit = AUTO_ARCHIVE_LIMIT): ResponseValidator<AutoArchiveUpcomingPage> {
  return (value) => {
    const row = record(value, "Invalid auto archive page");
    const total = row.total;
    if (typeof total !== "number" || !Number.isSafeInteger(total) || total < 0) throw new Error("Invalid auto archive page");
    return {
      total,
      nextCursor: cursor(row.nextCursor, "Invalid auto archive page"),
      items: parseItems(row.items, parseUpcomingItem, limit, "Invalid auto archive page"),
    };
  };
}

export function autoArchiveArchivedValidator(limit = AUTO_ARCHIVE_LIMIT): ResponseValidator<AutoArchiveArchivedPage> {
  return (value) => {
    const row = record(value, "Invalid auto archive page");
    return {
      nextCursor: cursor(row.nextCursor, "Invalid auto archive page"),
      items: parseItems(row.items, parseArchivedItem, limit, "Invalid auto archive page"),
    };
  };
}

export function autoArchiveKeepValidator(memberId: string): ResponseValidator<AutoArchiveKeepResponse> {
  const expected = memberId.toLowerCase();
  return (value) => {
    const row = record(value, "Invalid auto archive keep response");
    const keptUntil = calendarDate(row.keptUntil, "Invalid auto archive keep response");
    const savedMemberId = uuid(row.memberId, "Invalid auto archive keep response");
    if (savedMemberId.toLowerCase() !== expected) throw new Error("Wrong auto archive member");
    return { memberId: savedMemberId, keptUntil };
  };
}

export function autoArchivePageValidator(view: AutoArchiveView, limit = AUTO_ARCHIVE_LIMIT): ResponseValidator<AutoArchivePageData> {
  if (view === "archived") {
    const validate = autoArchiveArchivedValidator(limit);
    return (value) => ({ view: "archived", page: validate(value) });
  }
  const validate = autoArchiveUpcomingValidator(limit);
  return (value) => ({ view: "upcoming", page: validate(value) });
}

export function parseAutoArchiveQuery(params: AutoArchiveSearchParams): AutoArchiveQuery | null {
  if (params.view !== undefined && (typeof params.view !== "string" || params.view !== "archived")) return null;
  if (params.date !== undefined && (typeof params.date !== "string" || !validCalendarDate(params.date))) return null;
  if (params.after !== undefined && (typeof params.after !== "string" || params.after.length === 0 || params.after.length > 200)) return null;
  const view: AutoArchiveView = params.view === "archived" ? "archived" : "upcoming";
  return {
    view,
    date: view === "archived" && typeof params.date === "string" ? params.date : null,
    after: typeof params.after === "string" ? params.after : null,
  };
}

export function autoArchiveUpcomingQuery(after: string | null): URLSearchParams {
  const query = new URLSearchParams({ limit: String(AUTO_ARCHIVE_LIMIT) });
  if (after) query.set("after", after);
  return query;
}

export function autoArchiveArchivedQuery(date: string | null, after: string | null): URLSearchParams {
  const query = new URLSearchParams({ limit: String(AUTO_ARCHIVE_LIMIT) });
  if (date) query.set("date", date);
  if (after) query.set("after", after);
  return query;
}

export function autoArchiveHref(
  organizationId: string,
  view: AutoArchiveView = "upcoming",
  options: { date?: string | null; after?: string | null } = {},
): string {
  const query = new URLSearchParams({ organization: organizationId });
  if (view === "archived") {
    query.set("view", "archived");
    if (options.date) query.set("date", options.date);
  }
  if (options.after) query.set("after", options.after);
  return `${AUTO_ARCHIVE_PATH}?${query}`;
}

const REASON_TEXTS: Readonly<Record<AutoArchiveReason, (since: string) => string>> = {
  coverage_ended: (since) => `Abonnement terminé le ${since}`,
  never_subscribed: (since) => `Inscrit le ${since}, sans abonnement`,
  returned: (since) => `Réactivé le ${since}, sans nouvel abonnement`,
  kept: (since) => `Archivage repoussé le ${since}, sans nouvel abonnement`,
};

export function autoArchiveReasonText(item: Pick<AutoArchiveUpcomingItem, "reason" | "since">): string {
  return REASON_TEXTS[item.reason](formatSiteDate(item.since));
}

export function autoArchiveTotalText(total: number): string {
  return total === 1 ? "1 membre sera archivé automatiquement" : `${total} membres seront archivés automatiquement`;
}

export function keepFailureMessage(failure: CustomerFailure, code?: string): string {
  return memberFailureMessage(failure, code);
}
