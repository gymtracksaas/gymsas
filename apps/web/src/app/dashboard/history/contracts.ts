import { validCalendarDate, validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { parseMemberCode } from "../../../lib/member-code.ts";
import { asRecord } from "../../../lib/record.ts";
import type { ResponseValidator } from "@/lib/api/customer-api";

export const HISTORY_PATH = "/dashboard/history";
const HISTORY_PAGE_SIZE = 25;
const MAX_DUPLICATE_CODES = 5;

export const HISTORY_CATEGORY_LABELS = {
  member: "Membres",
  membership: "Abonnements",
  payment: "Paiements",
  staff: "Équipe",
  role: "Rôles",
  plan: "Formules",
  site: "Sites",
  settings: "Réglages",
} as const;

export type HistoryCategory = keyof typeof HISTORY_CATEGORY_LABELS;

export interface HistoryChange {
  field: string;
  from: string | null;
  to: string | null;
}

export interface HistoryPerson {
  authUserId: string;
  name: string | null;
}

export interface MembershipTerms {
  planName: string;
  priceMinor: string;
  startDate: string;
  endDate: string;
}

export interface HistoryImportSummary {
  totalRows: number;
  readyRows: number;
  duplicateRows: number;
  errorRows: number;
  skippedRows: number;
  correctedRows: number;
}

export interface HistoryImportResult {
  imported: number;
  refused: number;
  skipped: number;
  waiting: number;
}

export interface HistoryImportUndo {
  removed: number;
  kept: number;
}

export interface HistoryCoverageBatch {
  planName: string;
  endDate: string;
  count: number;
}

export interface HistoryEntry {
  id: string;
  action: string;
  category: string;
  createdAt: string;
  siteId: string | null;
  actor: HistoryPerson | null;
  member: { id: string; code: string | null; name: string | null; available: boolean } | null;
  target: { type: string; id: string; name: string | null };
  membershipId: string | null;
  amountMinor: string | null;
  reason: string | null;
  changes: HistoryChange[];
  erasedFields: string[];
  permissions: { added: string[]; removed: string[] } | null;
  sites: { addedIds: string[]; removedIds: string[] } | null;
  duplicateCodes: string[];
  membershipTerms: MembershipTerms | null;
  messageText: { message: string; language: string } | null;
  importSummary: HistoryImportSummary | null;
  importResult: HistoryImportResult | null;
  importUndo?: HistoryImportUndo;
  coverageBatch?: HistoryCoverageBatch;
}

export interface HistoryPage {
  items: HistoryEntry[];
  hasNewer: boolean;
  hasOlder: boolean;
  selectedActor?: HistoryPerson | null;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^(0|[1-9][0-9]{0,18})$/;

function invalid(): never {
  throw new Error("Invalid history page");
}

function record(value: unknown): Record<string, unknown> {
  return asRecord(value) ?? invalid();
}

function text(value: unknown): string {
  return typeof value === "string" ? value : invalid();
}

function uuid(value: unknown): string {
  return typeof value === "string" && UUID.test(value) ? value : invalid();
}

function flag(value: unknown): boolean {
  return typeof value === "boolean" ? value : invalid();
}

function list<T>(value: unknown, parse: (item: unknown) => T): T[] {
  return Array.isArray(value) ? value.map(parse) : invalid();
}

function nullable<T>(value: unknown, parse: (item: unknown) => T): T | null {
  return value === null ? null : parse(value);
}

function isCategory(value: unknown): value is HistoryCategory {
  return typeof value === "string" && Object.hasOwn(HISTORY_CATEGORY_LABELS, value);
}

function person(value: unknown): HistoryPerson {
  const row = record(value);
  return { authUserId: uuid(row.authUserId), name: nullable(row.name, text) };
}

function member(value: unknown): NonNullable<HistoryEntry["member"]> {
  const row = record(value);
  if (row.code === undefined) invalid();
  return { id: uuid(row.id), code: parseMemberCode(row.code), name: nullable(row.name, text), available: flag(row.available) };
}

function target(value: unknown): HistoryEntry["target"] {
  const row = record(value);
  return { type: text(row.type), id: uuid(row.id), name: nullable(row.name, text) };
}

function change(value: unknown): HistoryChange {
  const row = record(value);
  return { field: text(row.field), from: nullable(row.from, text), to: nullable(row.to, text) };
}

function amount(value: unknown): string {
  return typeof value === "string" && MINOR.test(value) ? value : invalid();
}

function membershipTerms(value: unknown): MembershipTerms | null {
  if (value === undefined || value === null) return null;
  const row = record(value);
  const planName = text(row.planName);
  if (!planName.trim() || !validCalendarDate(row.startDate) || !validCalendarDate(row.endDate) || row.endDate < row.startDate) invalid();
  return { planName, priceMinor: amount(row.priceMinor), startDate: row.startDate, endDate: row.endDate };
}

function duplicateCodes(value: unknown): string[] {
  if (value === undefined || value === null) return [];
  const codes = list(value, (code) => parseMemberCode(code) ?? invalid());
  return codes.length <= MAX_DUPLICATE_CODES ? codes : invalid();
}

function messageText(value: unknown): HistoryEntry["messageText"] {
  if (value === undefined || value === null) return null;
  const row = record(value);
  return { message: text(row.message), language: text(row.language) };
}

const IMPORT_SUMMARY_FIELDS = [
  "totalRows", "readyRows", "duplicateRows", "errorRows", "skippedRows", "correctedRows",
] as const;
const IMPORT_RESULT_FIELDS = ["imported", "refused", "skipped", "waiting"] as const;
const IMPORT_UNDO_FIELDS = ["removed", "kept"] as const;

function importSummary(value: unknown): HistoryImportSummary | null {
  if (value === undefined || value === null) return null;
  const row = record(value);
  const summary = {} as HistoryImportSummary;
  for (const field of IMPORT_SUMMARY_FIELDS) {
    const count = row[field];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 100_000) invalid();
    summary[field] = count;
  }
  return summary;
}

function importResult(value: unknown): HistoryImportResult | null {
  if (value === undefined || value === null) return null;
  const row = record(value);
  const result = {} as HistoryImportResult;
  for (const field of IMPORT_RESULT_FIELDS) {
    const count = row[field];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 100_000) invalid();
    result[field] = count;
  }
  return result;
}

function importUndo(value: unknown): HistoryImportUndo | undefined {
  if (value === undefined || value === null) return undefined;
  const row = record(value);
  const undo = {} as HistoryImportUndo;
  for (const field of IMPORT_UNDO_FIELDS) {
    const count = row[field];
    if (typeof count !== "number" || !Number.isInteger(count) || count < 0 || count > 100_000) invalid();
    undo[field] = count;
  }
  return undo;
}

function coverageBatch(value: unknown): HistoryCoverageBatch | undefined {
  if (value === undefined || value === null) return undefined;
  const row = record(value);
  const planName = text(row.planName);
  const count = row.count;
  if (!planName.trim() || !validCalendarDate(row.endDate)) invalid();
  if (typeof count !== "number" || !Number.isInteger(count) || count < 1 || count > 500) invalid();
  return { planName, endDate: row.endDate, count };
}

function entry(value: unknown): HistoryEntry {
  const row = record(value);
  const undo = importUndo(row.importUndo);
  const batch = coverageBatch(row.coverageBatch);
  return {
    id: uuid(row.id),
    action: text(row.action),
    category: text(row.category),
    createdAt: validUtcTimestamp(row.createdAt) ? row.createdAt : invalid(),
    siteId: nullable(row.siteId, uuid),
    actor: nullable(row.actor, person),
    member: nullable(row.member, member),
    target: target(row.target),
    membershipId: nullable(row.membershipId, uuid),
    amountMinor: nullable(row.amountMinor, amount),
    reason: nullable(row.reason, text),
    changes: list(row.changes, change),
    erasedFields: list(row.erasedFields, text),
    permissions: nullable(row.permissions, (permissions) => {
      const { added, removed } = record(permissions);
      return { added: list(added, text), removed: list(removed, text) };
    }),
    sites: nullable(row.sites, (sites) => {
      const { addedIds, removedIds } = record(sites);
      return { addedIds: list(addedIds, uuid), removedIds: list(removedIds, uuid) };
    }),
    duplicateCodes: duplicateCodes(row.duplicateCodes),
    membershipTerms: membershipTerms(row.membershipTerms),
    messageText: messageText(row.messageText),
    importSummary: importSummary(row.importSummary),
    importResult: importResult(row.importResult),
    ...(undo ? { importUndo: undo } : {}),
    ...(batch ? { coverageBatch: batch } : {}),
  };
}

export function historyPageValidator(actorAuthUserId?: string): ResponseValidator<HistoryPage> {
  return (value) => {
    const row = record(value);
    const items = list(row.items, entry);
    if (items.length > HISTORY_PAGE_SIZE) invalid();
    const page: HistoryPage = { items, hasNewer: flag(row.hasNewer), hasOlder: flag(row.hasOlder) };
    if (actorAuthUserId === undefined) return page;
    const selectedActor = nullable(row.selectedActor, person);
    if (selectedActor && selectedActor.authUserId.toLowerCase() !== actorAuthUserId.toLowerCase()) invalid();
    return { ...page, selectedActor };
  };
}

export interface HistoryFilters {
  siteId?: string;
  actorAuthUserId?: string;
  category?: HistoryCategory;
  from?: string;
  to?: string;
  member?: string;
  afterId?: string;
  beforeId?: string;
}

const FILTER_NAMES = ["siteId", "actorAuthUserId", "category", "from", "to", "member"] as const;
const CURSOR_NAMES = ["afterId", "beforeId"] as const;
const UUID_NAMES = ["siteId", "actorAuthUserId", ...CURSOR_NAMES] as const;

export type HistorySearchParams = Record<string, string | string[] | undefined>;
export type HistoryFilterIssue = { field: "from" | "to" | "member"; message: string };

const DATE_INVALID_MESSAGE = "Saisissez une date valide au format AAAA-MM-JJ.";
const DATE_REVERSED_MESSAGE = "La date « Au » doit être identique ou postérieure à la date « Du ».";
const MEMBER_INVALID_MESSAGE = "Saisissez le code du membre, par exemple 124, ou son ancien numéro, par exemple GT-000255.";

function memberTerm(value: string): string | null {
  if (/^[1-9][0-9]{2,8}$/.test(value)) return value;
  const digits = /^GT-([0-9]{6,19})$/i.exec(value)?.[1];
  if (!digits) return null;
  const number = BigInt(digits);
  if (number < BigInt(1) || number > BigInt("9223372036854775807") || number.toString().padStart(6, "0") !== digits) return null;
  return `GT-${digits}`;
}

type HistoryFilterValues = Partial<Record<(typeof FILTER_NAMES | typeof CURSOR_NAMES)[number], string>>;

function filterIssue({ from, to, member: term }: HistoryFilterValues): HistoryFilterIssue | null {
  if (from && !validCalendarDate(from)) return { field: "from", message: DATE_INVALID_MESSAGE };
  if (to && !validCalendarDate(to)) return { field: "to", message: DATE_INVALID_MESSAGE };
  if (from && to && from > to) return { field: "to", message: DATE_REVERSED_MESSAGE };
  if (term && !memberTerm(term)) return { field: "member", message: MEMBER_INVALID_MESSAGE };
  return null;
}

export function readHistoryFilters(params: HistorySearchParams): { filters: HistoryFilters; issue: HistoryFilterIssue | null } | null {
  const values: HistoryFilterValues = {};
  for (const name of [...FILTER_NAMES, ...CURSOR_NAMES]) {
    const value = params[name];
    if (Array.isArray(value)) return null;
    if (value?.trim()) values[name] = value.trim();
  }
  const invalidId = UUID_NAMES.some((name) => {
    const value = values[name];
    return value !== undefined && !UUID.test(value);
  });
  if (invalidId || (values.afterId && values.beforeId)) return null;
  const { category, member: term, ...others } = values;
  if (category && !isCategory(category)) return null;
  const normalizedMember = term && memberTerm(term);
  return {
    filters: { ...others, ...(isCategory(category) ? { category } : {}), ...(normalizedMember ? { member: normalizedMember } : {}) },
    issue: filterIssue(values),
  };
}

export function historyQuery(filters: HistoryFilters): URLSearchParams {
  const query = new URLSearchParams({ limit: String(HISTORY_PAGE_SIZE) });
  for (const name of [...FILTER_NAMES, ...CURSOR_NAMES]) {
    const value = filters[name];
    if (value) query.set(name, value);
  }
  return query;
}

export function historyHref(organizationId: string, filters: HistoryFilters = {}): string {
  const query = historyQuery(filters);
  query.delete("limit");
  query.set("organization", organizationId);
  return `${HISTORY_PATH}?${query}`;
}
