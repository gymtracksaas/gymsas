import type { CustomerApiResult } from "@/lib/api/customer-api";
import { parseRenewalOptions } from "./renewal-contract";

export type CheckoutOutcome<T> = { ok: true; data: T } | { ok: false; message: string; code?: string; uncertain?: true };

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
  const messages: Record<string, string> = {
    CASH_CODE_REQUIRED: "Un code de caisse à 4 chiffres est requis. Rouvrez cette fenêtre pour saisir votre code, ou configurez-le d’abord.",
    CASH_CODE_INVALID: "Code de caisse incorrect.",
    CASH_CODE_LOCKED: "Trop de tentatives. Réessayez dans 15 minutes.",
    REAUTH_REQUIRED: "Votre mot de passe n’a pas été confirmé.",
    BUSINESS_CONFLICT: "La situation a changé. Vérifiez la période ou le reçu avant de recommencer.",
    FORBIDDEN: "Vous ne pouvez pas effectuer cette opération.",
  };
  return { ok: false as const, message: messages[result.code ?? ""] ??
    (result.failure === "uncertain-mutation" ? "Confirmation indisponible. Réessayez la même opération pour vérifier son résultat." : "Opération indisponible. Vérifiez votre accès et réessayez."),
    ...(result.failure === "uncertain-mutation" ? { uncertain: true as const } : {}),
    ...(result.code ? { code: result.code } : {}) };
}

export function receipt(value: unknown) {
  const row = record(value);
  return { id: string(row.id), amount: string(row.amountMinor), receivedAt: string(row.receivedAt), reversed: row.reversal !== null };
}


export function checkoutPeriod(value: unknown) {
  const row = record(value);
  if (row.paymentId !== null && (typeof row.paymentId !== "string" || !safeId(row.paymentId))) {
    throw Error("Invalid period payment");
  }
  return { timeZone: string(row.timeZone), amount: string(row.amount), from: string(row.from), until: string(row.until), paymentId: row.paymentId, state: string(row.state) };
}

function failure(row: Record<string, unknown>) {
  return { ok: false as const, message: string(row.message) };
}

function checkoutReceipt(value: unknown) {
  const row = record(value);
  if (row.ok === false) return failure(row);
  if (row.ok !== true) throw Error("Invalid receipt status");
  const data = record(row.data);
  if (typeof data.reversed !== "boolean") throw Error("Invalid receipt reversal status");
  return { ok: true as const, data: {
    id: string(data.id), amount: string(data.amount), receivedAt: string(data.receivedAt), reversed: data.reversed,
  } };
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
  throw Error("Invalid checkout read");
}

export type CheckoutReadResult = ReturnType<typeof parseCheckoutRead>;
