import type { CustomerApiResult, CustomerFailure } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { formatSiteDateTime } from "../../../lib/format.ts";
import { cashCodeCopy } from "./cash-code-copy.ts";
import { cashRecovery } from "./checkout-recovery.ts";
import { receiptMembership } from "./collection-receipt.ts";
import { parseRenewalOptions } from "./renewal-contract.ts";

export type CheckoutOutcome<T> = { ok: true; data: T } | { ok: false; message: string; code?: string; failure?: CustomerFailure; uncertain?: true };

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
    BUSINESS_CONFLICT: "La situation a changé. Vérifiez la période ou le reçu avant de recommencer.",
  };
  const fallback = recovery
    ? cashCodeCopy.recovery[recovery]
    : result.failure === "uncertain-mutation"
      ? "Confirmation indisponible. Réessayez la même opération pour vérifier son résultat."
      : "Opération indisponible. Vérifiez votre accès et réessayez.";
  return { ok: false as const, message: messages[result.code ?? ""] ?? fallback,
    failure: result.failure,
    ...(result.failure === "uncertain-mutation" ? { uncertain: true as const } : {}),
    ...(result.code ? { code: result.code } : {}) };
}

function receipt(value: unknown) {
  const row = record(value);
  return receiptFields(row, row.reversal !== null);
}

function receiptFields(row: Record<string, unknown>, reversed: boolean) {
  return { id: string(row.id), amount: string(row.amountMinor), receivedAt: string(row.receivedAt), reversed };
}

export type PaymentReceipt = ReturnType<typeof receiptFields> & { receivedAtText?: string };

export function sitedReceipt(value: unknown) {
  const row = record(value);
  return { data: receipt(value), siteId: row.collectedSiteId ?? row.siteId };
}

export function siteTimeZone(organization: MeContextOrganization, siteId: unknown) {
  return typeof siteId === "string"
    ? organization.sites.find(site => site.id.toLowerCase() === siteId.toLowerCase())?.timezone
    : undefined;
}

export function withReceivedAtText(data: ReturnType<typeof receiptFields>, timeZone: string | undefined): PaymentReceipt {
  const receivedAtText = timeZone ? formatSiteDateTime(data.receivedAt, timeZone) : "";
  return receivedAtText ? { ...data, receivedAtText } : data;
}

export function linkedReceipt(value: unknown, paymentId: string) {
  const row = record(value);
  if (row.id !== paymentId || typeof row.reversed !== "boolean") throw Error("Wrong receipt");
  return receiptFields(row, row.reversed);
}


export function checkoutPeriod(value: unknown) {
  const row = record(value);
  if (row.paymentId !== null && (typeof row.paymentId !== "string" || !safeId(row.paymentId))) {
    throw Error("Invalid period payment");
  }
  return { timeZone: string(row.timeZone), amount: string(row.amount), from: string(row.from), until: string(row.until), paymentId: row.paymentId, state: string(row.state) };
}

function failure(row: Record<string, unknown>) {
  return { ok: false as const, message: string(row.message), ...(row.failure === "forbidden" ? { failure: "forbidden" as const } : {}) };
}

function checkoutReceipt(value: unknown) {
  const row = record(value);
  if (row.ok === false) return failure(row);
  if (row.ok !== true) throw Error("Invalid receipt status");
  const data = record(row.data);
  if (typeof data.reversed !== "boolean") throw Error("Invalid receipt reversal status");
  const saved: PaymentReceipt = {
    id: string(data.id), amount: string(data.amount), receivedAt: string(data.receivedAt), reversed: data.reversed,
    ...(typeof data.receivedAtText === "string" ? { receivedAtText: data.receivedAtText } : {}),
  };
  return { ok: true as const, data: saved };
}

export function parseCheckoutRead(value: unknown) {
  const row = record(value);
  if (row.ok === false) return failure(row);
  if (row.ok === true && row.kind === "renew") {
    return { ok: true as const, kind: "renew" as const, options: parseRenewalOptions(row.options) };
  }
  if (row.ok === true && row.kind === "cash") {
    return { ok: true as const, kind: "cash" as const, period: checkoutPeriod(row.period),
      receipt: row.receipt === null ? null : checkoutReceipt(row.receipt) };
  }
  if (row.ok === true && row.kind === "receipt") {
    return { ok: true as const, kind: "receipt" as const, membership: receiptMembership(row.membership) };
  }
  throw Error("Invalid checkout read");
}

export type CheckoutReadResult = ReturnType<typeof parseCheckoutRead>;
