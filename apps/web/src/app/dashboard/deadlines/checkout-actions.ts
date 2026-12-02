"use server";

import { requestCustomerApi, type CustomerApiResult } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

import { cashCodeCopy, type CashCodeLocale } from "./cash-code-copy.ts";
import { canCollectCash, canReadCashReceipts, canRenewWithCollect } from "./contracts";
import { parseRenewalOptions, parseRenewalResult } from "./renewal-contract";
import { renewalAttemptBody, type RenewalAttempt } from "./renewal-attempt";

type CheckoutOutcome<T> = { ok: true; data: T } | { ok: false; message: string; code?: string };

const invalid: CheckoutOutcome<never> = { ok: false, message: "Données invalides. Rouvrez la fiche." };
const safeId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const ownerOnly = (organization: MeContextOrganization) =>
  organization.status === "active" && organization.role === "owner";
function record(value: unknown) {
  if (!value || typeof value !== "object") throw Error("Invalid response");
  return value as Record<string, unknown>;
}
function string(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid field");
  return value;
}

function message<T>(result: CustomerApiResult<T>): CheckoutOutcome<T> {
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
    ...(result.code ? { code: result.code } : {}) };
}

export async function configureCode(org: string, pin: string, password: string, locale: CashCodeLocale = "fr"): Promise<CheckoutOutcome<true>> {
  const result = await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, method: "POST", path: "/payments/cash-code",
    body: { pin, password }, validateResponse: value => {
      if (record(value).configured !== true) throw Error("Missing confirmation");
      return true as const;
    } });
  if (result.ok || locale !== "en") return message(result);
  const copy = cashCodeCopy.en;
  if (result.code === "REAUTH_REQUIRED") return { ok: false, message: copy.reauth };
  if (result.failure === "forbidden") return { ok: false, message: copy.forbidden };
  return { ok: false, message: result.failure === "uncertain-mutation" ? copy.uncertain : copy.unavailable };
}

export async function loadPeriod(org: string, id: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, path: "/membership-periods/" + id,
    validateResponse: value => {
      const row = record(value);
      if (row.id !== id) throw Error("Wrong period");
      return { amount: string(row.priceMinor), from: string(row.startsOn), until: string(row.endsOnExclusive),
        paymentId: row.paymentId === null ? null : string(row.paymentId), state: string(row.state) };
    } }));
}

function receipt(value: unknown) {
  const row = record(value);
  return { id: string(row.id), amount: string(row.amountMinor), receivedAt: string(row.receivedAt), reversed: row.reversal !== null };
}

export async function getReceipt(org: string, id: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canReadCashReceipts, path: "/payments/" + id, validateResponse: receipt }));
}

export async function collectCash(org: string, key: string, periodId: string, amountMinor: string, pin: string | null) {
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, path: "/payments", method: "POST",
    idempotencyKey: key, body: pin === null ? { periodId, amountMinor } : { periodId, amountMinor, pin }, validateResponse: receipt }));
}

export async function reverseCash(org: string, key: string, id: string, reason: string, pin: string | null) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: ownerOnly, path: "/payments/" + id + "/reversals",
    method: "POST", idempotencyKey: key, body: pin === null ? { reason } : { reason, pin }, validateResponse: receipt }));
}

export async function renewalOptions(org: string, id: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canRenewWithCollect,
    path: "/membership-deadlines/" + id + "/renewal", validateResponse: parseRenewalOptions }));
}

export async function renew(org: string, key: string, id: string, attempt: RenewalAttempt, pin: string | null) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canRenewWithCollect,
    path: "/membership-deadlines/" + id + "/renewal", method: "POST", idempotencyKey: key,
    body: renewalAttemptBody(attempt, pin), validateResponse: parseRenewalResult }));
}
