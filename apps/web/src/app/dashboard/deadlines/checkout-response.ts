import { parseReceiptSnapshot, receiptSnapshotFields } from './receipt-number.ts';
import { feesTotal, parsePaidFees } from '../_lib/fee-confirmation.ts';
import type { CustomerApiResult, CustomerFailure } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { MEMBER_GONE_MESSAGE, MEMBER_GONE_UNSAVED_MESSAGE } from "../members/contracts.ts";
import { formatSiteDateTime } from "../../../lib/format.ts";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { parseMembershipSummary, type MembershipSummary } from "../_lib/membership-payment.ts";
import { paidPricesField, priceChangeRefusal } from "../_lib/price-change.ts";
import { quoteField, type QuoteChange } from "../_lib/quote.ts";
import { cashCodeCopy } from "./cash-code-copy.ts";
import { cashRecovery } from "./checkout-recovery.ts";
import { receiptMembership } from "./collection-receipt.ts";
import { parseRenewalOptions } from "./renewal-contract.ts";

export type CheckoutOutcome<T> = { ok: true; data: T } | { ok: false; message: string; code?: string; failure?: CustomerFailure; uncertain?: true; quoteChange?: QuoteChange };

export const invalid = { ok: false as const, message: "Données invalides. Rouvrez la fiche." };
export const safeId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
export function record(value: unknown) {
  if (!value || typeof value !== "object") throw Error("Invalid response");
  return value as Record<string, unknown>;
}
function string(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid field");
  return value;
}

export function message(result: Extract<CustomerApiResult<never>, { ok: false }>): Extract<CheckoutOutcome<never>, { ok: false }>;
export function message<T>(result: CustomerApiResult<T>): CheckoutOutcome<T>;
export function message<T>(result: CustomerApiResult<T>): CheckoutOutcome<T> {
  if (result.ok) return { ok: true as const, data: result.data };
  const recovery = cashRecovery(result);
  const messages: Record<string, string> = {
    REAUTH_REQUIRED: "Votre mot de passe n’a pas été confirmé.",
    MEMBER_ARCHIVED: "Ce membre est archivé. Réactivez sa fiche avant de renouveler ou d’ajouter un abonnement.",
    BUSINESS_CONFLICT: "La situation a changé. Vérifiez la période ou le reçu avant de recommencer.",
  };
  const fallback = recovery
    ? cashCodeCopy.recovery[recovery]
    : result.failure === "uncertain-mutation"
      ? "Confirmation indisponible. Réessayez la même opération pour vérifier son résultat."
      : result.failure === "not-found"
        ? result.mutationOutcome ? MEMBER_GONE_UNSAVED_MESSAGE : MEMBER_GONE_MESSAGE
        : "Opération indisponible. Vérifiez votre accès et réessayez.";
  return { ok: false as const, message: messages[result.code ?? ""] ?? priceChangeRefusal(result, false) ?? fallback,
    failure: result.failure,
    ...(result.failure === "uncertain-mutation" ? { uncertain: true as const } : {}),
    ...(result.code ? { code: result.code } : {}) };
}

function receipt(value: unknown) {
  const row = record(value);
  return receiptFields(row, row.reversal !== null);
}

function membershipReceiptAmount(amount: string, insurance: unknown): { membershipAmount: string; insuranceAmountMinor?: string } {
  if (insurance === undefined) return { membershipAmount: amount };
  if (typeof insurance !== "string" || !/^[1-9][0-9]{0,11}$/.test(insurance) || BigInt(insurance) > BigInt(amount)) throw Error("Invalid insurance amount");
  return { membershipAmount: (BigInt(amount) - BigInt(insurance)).toString(), insuranceAmountMinor: insurance };
}
function receiptFields(row: Record<string, unknown>, reversed: boolean) {
  const amount = string(row.amountMinor);
  const fees = row.fees === undefined ? undefined : parsePaidFees(row.fees);
  if (feesTotal(fees) > BigInt(amount)) throw Error("Invalid fee amount");
  const { membershipAmount, insuranceAmountMinor } = membershipReceiptAmount((BigInt(amount) - feesTotal(fees)).toString(), row.insuranceAmountMinor);
  return { ...(row.lateCash===true?{lateCash:true}:{}), ...receiptSnapshotFields(row), ...(row.receiptSnapshot ? { receiptSnapshot: parseReceiptSnapshot(row.receiptSnapshot) } : {}), id: string(row.id), amount, receivedAt: string(row.receivedAt), reversed, ...paidPricesField(row.priceChange, membershipAmount, row.offer),
    ...(insuranceAmountMinor ? { insuranceAmountMinor } : {}), ...(fees?.length ? { fees } : {}) };
}

interface ReceiptSite {
  id: string;
  name: string;
  timezone: string;
}

export type PaymentReceipt = ReturnType<typeof receiptFields> & { receivedAtText?: string; site?: Pick<ReceiptSite, "id" | "name"> };

export function sitedReceipt(value: unknown) {
  const row = record(value);
  const siteId = row.collectedSiteId ?? row.siteId;
  const details = row.receiptDetails ? record(row.receiptDetails) : null;
  const hiddenSite = details ? receiptSite({ id: siteId, name: details.siteName, timezone: details.timezone }) : undefined;
  return { data: receipt(value), siteId, hiddenSite };
}

function receiptSite(value: unknown): ReceiptSite {
  const row = record(value);
  return { id: string(row.id), name: string(row.name), timezone: string(row.timezone) };
}

export function siteReceipt(data: ReturnType<typeof receiptFields>, site: ReceiptSite): PaymentReceipt {
  return { ...withReceivedAtText(data, site.timezone), site: { id: site.id, name: site.name } };
}

export function organizationSite(organization: MeContextOrganization, siteId: unknown) {
  return typeof siteId === "string"
    ? organization.sites.find(site => site.id.toLowerCase() === siteId.toLowerCase())
    : undefined;
}

function withReceivedAtText(data: ReturnType<typeof receiptFields>, timeZone: string | undefined): PaymentReceipt {
  const receivedAtText = timeZone ? formatSiteDateTime(data.receivedAt, timeZone) : "";
  return receivedAtText ? { ...data, receivedAtText } : data;
}

export function linkedReceipt(value: unknown, paymentId: string, timeZone: string): PaymentReceipt {
  const row = record(value);
  if (row.id !== paymentId || typeof row.reversed !== "boolean") throw Error("Wrong receipt");
  const data = receiptFields(row, row.reversed);
  return row.site ? siteReceipt(data, receiptSite(row.site)) : withReceivedAtText(data, timeZone);
}


export function checkoutPeriod(value: unknown) {
  const row = record(value);
  if (row.paymentId !== null && (typeof row.paymentId !== "string" || !safeId(row.paymentId))) {
    throw Error("Invalid period payment");
  }
  return { timeZone: string(row.timeZone), amount: string(row.amount), from: string(row.from), until: string(row.until), paymentId: row.paymentId, state: string(row.state), ...(row.insuranceDue === true ? { insuranceDue: true as const } : {}), ...(row.insuranceDue === true && typeof row.memberId === "string" && safeId(row.memberId) ? { memberId: row.memberId } : {}) };
}

function failure(row: Record<string, unknown>) {
  return { ok: false as const, message: string(row.message),
    ...(row.failure === "forbidden" || row.failure === "not-found" ? { failure: row.failure } : {}) };
}

function checkoutReceipt(value: unknown) {
  const row = record(value);
  if (row.ok === false) return failure(row);
  if (row.ok !== true) throw Error("Invalid receipt status");
  const data = record(row.data);
  if (typeof data.reversed !== "boolean") throw Error("Invalid receipt reversal status");
  const site = data.site ? record(data.site) : null;
  const amount = string(data.amount);
  const fees = data.fees === undefined ? undefined : parsePaidFees(data.fees);
  if (feesTotal(fees) > BigInt(amount)) throw Error("Invalid fee amount");
  const { membershipAmount, insuranceAmountMinor } = membershipReceiptAmount((BigInt(amount) - feesTotal(fees)).toString(), data.insuranceAmountMinor);
  const saved: PaymentReceipt = {
    ...receiptSnapshotFields(data), ...(data.receiptSnapshot ? { receiptSnapshot: parseReceiptSnapshot(data.receiptSnapshot) } : {}),
    id: string(data.id), amount, receivedAt: string(data.receivedAt), reversed: data.reversed,
    ...paidPricesField(data.priceChange, membershipAmount),
    ...(insuranceAmountMinor ? { insuranceAmountMinor } : {}), ...(fees?.length ? { fees } : {}),
    ...(typeof data.receivedAtText === "string" ? { receivedAtText: data.receivedAtText } : {}),
    ...(site ? { site: { id: string(site.id), name: string(site.name) } } : {}),
  };
  return { ok: true as const, data: saved };
}

const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function optionalSummary(row: Record<string, unknown>): MembershipSummary | null | undefined {
  if (!Object.hasOwn(row, "membershipSummary")) return undefined;
  return row.membershipSummary === null ? null : parseMembershipSummary(row.membershipSummary);
}

function settlementRead(value: unknown) {
  const row = record(value);
  for (const key of ["id", "memberId", "siteId", "planId"] as const) {
    if (typeof row[key] !== "string" || !UUID.test(row[key] as string)) throw Error("Invalid settlement membership");
  }
  if (!validCalendarDate(row.startDate) || !validCalendarDate(row.endDate) || row.endDate < row.startDate) {
    throw Error("Invalid settlement dates");
  }
  if (typeof row.price !== "string" || !PRICE.test(row.price)) throw Error("Invalid settlement price");
  return {
    id: row.id as string, memberId: row.memberId as string, siteId: row.siteId as string, planId: row.planId as string,
    startDate: row.startDate, endDate: row.endDate, price: row.price, ...quoteField(row.quote),
  };
}

export function parseCheckoutRead(value: unknown) {
  const row = record(value);
  if (row.ok === false) return failure(row);
  if (row.ok === true && row.kind === "renew") {
    const summary = optionalSummary(row);
    return { ok: true as const, kind: "renew" as const, options: parseRenewalOptions(row.options),
      ...(summary !== undefined ? { membershipSummary: summary } : {}) };
  }
  if (row.ok === true && row.kind === "settle") {
    const summary = optionalSummary(row);
    return { ok: true as const, kind: "settle" as const, membership: settlementRead(row.membership),
      ...(summary !== undefined ? { membershipSummary: summary } : {}) };
  }
  if (row.ok === true && row.kind === "cash") {
    return { ok: true as const, kind: "cash" as const, period: checkoutPeriod(row.period),
      receipt: row.receipt === null ? null : checkoutReceipt(row.receipt), ...quoteField(row.quote) };
  }
  if (row.ok === true && row.kind === "receipt") {
    return { ok: true as const, kind: "receipt" as const, membership: receiptMembership(row.membership) };
  }
  throw Error("Invalid checkout read");
}

export type CheckoutReadResult = ReturnType<typeof parseCheckoutRead>;
