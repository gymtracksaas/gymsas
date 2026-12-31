import { receiptNumberField } from '../deadlines/receipt-number.ts';
import { feesTotal, parsePaidFees, type PaidFee } from "../_lib/fee-confirmation.ts";
import type { ResponseValidator } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { parseMemberCode } from "../../../lib/member-code.ts";
import { parseListedCorrection, type ListedCorrection } from "./correction-contract.ts";

export interface LedgerPayment {  id: string;
  membershipId: string | null;
  receiptNumber?: string;
  insuranceAmountMinor?: string;
  fees?: PaidFee[];
  memberCode: string | null;
  siteId: string;
  collectedSiteId: string;
  amountMinor: string;
  receivedAt: string;
  recordedBy: { id: string; email: string | null; displayName: string | null; role: "owner" | "manager" | null; identified: boolean };
  reversal: { reason: string; reversedAt: string } | null;
  correction: ListedCorrection | null;
}

export interface LedgerFilters {
  afterId?: string;
  beforeId?: string;
  reversal?: "active" | "reversed";
  siteId?: string;
  recordedByAuthUserId?: string;
  receivedFrom?: string;
  receivedTo?: string;
}

export type LedgerSearchParams = Record<string, string | string[] | undefined>;

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const MINOR = /^(0|[1-9][0-9]{0,18})$/;

function isCalendarDate(value: string): boolean {
  if (!DATE.test(value)) return false;
  const parsed = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 10) === value;
}

export function ledgerDateInputType(value: string): "date" | "text" {
  return !value || isCalendarDate(value) ? "date" : "text";
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TIMESTAMP = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

function isText(value: unknown): value is string {
  return typeof value === "string";
}

export type LedgerCollector = { authUserId: string; label: string };

export interface LedgerPage {
  items: LedgerPayment[];
  hasMore: boolean;
  selectedCollector?: LedgerCollector | null;
}

export function collectorLabel(member: { displayName: string | null; role: "owner" | "manager" | null }): string {
  return member.displayName?.trim() || (member.role === "owner" ? "Propriétaire" : "Assistant");
}

export const ledgerPage: ResponseValidator<LedgerPage> = (value) => {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid ledger page");
  const record = value as Record<string, unknown>;
  if (!Array.isArray(record.items) || typeof record.hasMore !== "boolean") throw new Error("Invalid ledger page");
  const page: LedgerPage = { items: record.items.map(payment), hasMore: record.hasMore };
  if (record.selectedCollector !== undefined) page.selectedCollector = selectedCollector(record.selectedCollector);
  return page;
};

function selectedCollector(value: unknown): LedgerCollector | null {
  if (value === null) return null;
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid selected collector");
  const collector = value as Record<string, unknown>;
  const { authUserId, displayName, role } = collector;
  if (!isText(authUserId) || !UUID.test(authUserId) ||
      !(displayName === null || typeof displayName === "string") ||
      !(role === null || role === "owner" || role === "manager")) {
    throw new Error("Invalid selected collector");
  }
  return { authUserId, label: collectorLabel({ displayName, role }) };
}

function payment(value: unknown): LedgerPayment {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new Error("Invalid ledger payment");
  const row = value as Record<string, unknown>;
  const recordedBy = row.recordedBy as Record<string, unknown> | null | undefined;
  const reversal = row.reversal as Record<string, unknown> | null | undefined;
  if (!isText(row.id) || !UUID.test(row.id) ||
      !(row.membershipId === null ? (typeof row.insuranceAmountMinor === "string" || Array.isArray(row.fees) && row.fees.length > 0) : isText(row.membershipId) && UUID.test(row.membershipId)) ||
      !isText(row.siteId) || !UUID.test(row.siteId) ||
      !isText(row.collectedSiteId) || !UUID.test(row.collectedSiteId) ||
      !isText(row.amountMinor) || !MINOR.test(row.amountMinor) ||
      !isText(row.receivedAt) || !TIMESTAMP.test(row.receivedAt) ||
      !recordedBy || Array.isArray(recordedBy) ||
      !isText(recordedBy.id) || !UUID.test(recordedBy.id) ||
      !((recordedBy.email === null || isText(recordedBy.email))) ||
      !(recordedBy.displayName === undefined || recordedBy.displayName === null || isText(recordedBy.displayName)) ||
      !(recordedBy.role === undefined || recordedBy.role === null || recordedBy.role === "owner" || recordedBy.role === "manager") ||
      !(recordedBy.identified === undefined || typeof recordedBy.identified === "boolean")) {
    throw new Error("Invalid ledger payment");
  }
  const fees = row.fees === undefined ? undefined : parsePaidFees(row.fees);
  const insuranceAmountMinor = row.insuranceAmountMinor;
  if (feesTotal(fees) > BigInt(row.amountMinor)) throw Error("Invalid fee amount");
  if (insuranceAmountMinor !== undefined && (typeof insuranceAmountMinor !== "string" || !/^[1-9][0-9]{0,11}$/.test(insuranceAmountMinor) ||
    BigInt(insuranceAmountMinor) + feesTotal(fees) > BigInt(row.amountMinor))) throw new Error("Invalid insurance amount");
  let reversalView: LedgerPayment["reversal"] = null;
  if (reversal !== null) {
    if (!reversal || Array.isArray(reversal) ||
        !isText(reversal.reason) || !isText(reversal.reversedAt) || !TIMESTAMP.test(reversal.reversedAt)) {
      throw new Error("Invalid ledger reversal");
    }
    reversalView = { reason: reversal.reason, reversedAt: reversal.reversedAt };
  }
  return {
    id: row.id,
    membershipId: row.membershipId as string | null,
    ...receiptNumberField(row.receiptNumber),
    ...(insuranceAmountMinor ? { insuranceAmountMinor } : {}),
    ...(fees?.length ? { fees } : {}),
    memberCode: parseMemberCode(row.memberCode),
    siteId: row.siteId,
    collectedSiteId: row.collectedSiteId,
    amountMinor: row.amountMinor,
    receivedAt: row.receivedAt,
    recordedBy: { id: recordedBy.id, email: recordedBy.email,
      displayName: recordedBy.displayName ?? null, role: recordedBy.role ?? null, identified: recordedBy.identified ?? false },
    reversal: reversalView,
    correction: parseListedCorrection(row.correction),
  };
}

function oneValue(value: string | string[] | undefined): string | undefined {
  return typeof value === "string" && value ? value : undefined;
}

export function ledgerFilters(params: Record<string, string | string[] | undefined>): LedgerFilters | null {
  const { afterId, beforeId, reversal } = params;
  if (afterId !== undefined && (typeof afterId !== "string" || !UUID.test(afterId))) return null;
  if (beforeId !== undefined && (typeof beforeId !== "string" || !UUID.test(beforeId) || afterId)) return null;
  if (reversal !== undefined && reversal !== "" && reversal !== "active" && reversal !== "reversed") return null;
  const siteId = oneValue(params.siteId);
  const recordedByAuthUserId = oneValue(params.recordedByAuthUserId);
  const receivedFrom = oneValue(params.receivedFrom);
  const receivedTo = oneValue(params.receivedTo);
  if ((params.siteId !== undefined && params.siteId !== "" && siteId === undefined) ||
      (params.recordedByAuthUserId !== undefined && params.recordedByAuthUserId !== "" && recordedByAuthUserId === undefined) ||
      (params.receivedFrom !== undefined && params.receivedFrom !== "" && receivedFrom === undefined) ||
      (params.receivedTo !== undefined && params.receivedTo !== "" && receivedTo === undefined)) {
    return null;
  }
  if ((siteId !== undefined && !UUID.test(siteId)) ||
      (recordedByAuthUserId !== undefined && !UUID.test(recordedByAuthUserId)) ||
      (receivedFrom !== undefined && !isCalendarDate(receivedFrom)) ||
      (receivedTo !== undefined && !isCalendarDate(receivedTo))) {
    return null;
  }
  return {
    ...(afterId ? { afterId } : {}),
    ...(beforeId ? { beforeId } : {}),
    ...(reversal ? { reversal } : {}),
    ...(siteId ? { siteId } : {}),
    ...(recordedByAuthUserId ? { recordedByAuthUserId } : {}),
    ...(receivedFrom ? { receivedFrom } : {}),
    ...(receivedTo ? { receivedTo } : {}),
  };
}

export type LedgerDateIssue = { field: "receivedFrom" | "receivedTo"; message: string };

const LEDGER_DATE_INVALID_MESSAGE = "Saisissez une date valide au format AAAA-MM-JJ.";
const LEDGER_DATE_REVERSED_MESSAGE = "La date « Au » doit être identique ou postérieure à la date « Encaissé du ».";

export function ledgerDateIssue(params: LedgerSearchParams): LedgerDateIssue | null {
  const receivedFrom = params.receivedFrom;
  const receivedTo = params.receivedTo;
  if (Array.isArray(receivedFrom) || Array.isArray(receivedTo)) return null;
  if (typeof receivedFrom === "string" && receivedFrom && !isCalendarDate(receivedFrom)) {
    return { field: "receivedFrom", message: LEDGER_DATE_INVALID_MESSAGE };
  }
  if (typeof receivedTo === "string" && receivedTo && !isCalendarDate(receivedTo)) {
    return { field: "receivedTo", message: LEDGER_DATE_INVALID_MESSAGE };
  }
  if (typeof receivedFrom === "string" && receivedFrom && typeof receivedTo === "string" && receivedTo && receivedFrom > receivedTo) {
    return { field: "receivedTo", message: LEDGER_DATE_REVERSED_MESSAGE };
  }
  return null;
}

export function ledgerFiltersWithoutDates(params: LedgerSearchParams): LedgerFilters | null {
  return ledgerFilters({ ...params, receivedFrom: undefined, receivedTo: undefined });
}

export function ledgerQuery(filters: LedgerFilters, offset: number, limit: number): URLSearchParams {
  const query = new URLSearchParams({ limit: String(limit), offset: String(filters.afterId || filters.beforeId ? 0 : offset) });
  if (filters.reversal) query.set("reversal", filters.reversal);
  if (filters.afterId) query.set("afterId", filters.afterId);
  if (filters.beforeId) query.set("beforeId", filters.beforeId);
  if (filters.siteId) query.set("siteId", filters.siteId);
  if (filters.recordedByAuthUserId) query.set("recordedByAuthUserId", filters.recordedByAuthUserId);
  if (filters.receivedFrom) query.set("receivedFrom", filters.receivedFrom);
  if (filters.receivedTo) query.set("receivedTo", filters.receivedTo);
  query.set("view", "ledger");
  return query;
}

export function ledgerHref(organizationId: string, filters: LedgerFilters, offset = 0): string {
  const query = new URLSearchParams();
  if (filters.reversal) query.set("reversal", filters.reversal);
  if (offset > 0 && filters.afterId) query.set("afterId", filters.afterId);
  if (offset > 0 && filters.beforeId) query.set("beforeId", filters.beforeId);
  if (filters.siteId) query.set("siteId", filters.siteId);
  if (filters.recordedByAuthUserId) query.set("recordedByAuthUserId", filters.recordedByAuthUserId);
  if (filters.receivedFrom) query.set("receivedFrom", filters.receivedFrom);
  if (filters.receivedTo) query.set("receivedTo", filters.receivedTo);
  if (offset) query.set("offset", String(offset));
  query.set("organization", organizationId);
  return `/dashboard/payments?${query}`;
}

export function reverseValidationError(reason: string, pin: string | null, cashPinRequired: boolean): string | null {
  const trimmed = reason.trim();
  if (!trimmed) return "Indiquez le motif.";
  if (trimmed.length > 500) return "Le motif est limité à 500 caractères.";
  if (cashPinRequired && (pin === null || !/^[0-9]{4}$/.test(pin))) {
    return "Saisissez votre code de caisse à 4 chiffres.";
  }
  return null;
}

export function canViewLedger(organization: MeContextOrganization): boolean {
  return organization.role === "owner";
}
