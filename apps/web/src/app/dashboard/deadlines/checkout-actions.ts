"use server";

import { requestCustomerApi, type CustomerApiResult } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

const owner = (org: MeContextOrganization) => org.role === "owner" && org.status === "active";
const safeId = (id: string) => /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id);
const invalid = { ok: false as const, message: "Données invalides. Rouvrez la fiche." };
function record(value: unknown) {
  if (!value || typeof value !== "object") throw Error("Invalid response");
  return value as Record<string, unknown>;
}
function string(value: unknown) {
  if (typeof value !== "string") throw Error("Invalid field");
  return value;
}

function message<T>(result: CustomerApiResult<T>) {
  if (result.ok) return { ok: true as const, data: result.data };
  const messages: Record<string, string> = {
    CASH_CODE_REQUIRED: "Configurez votre code de caisse avant de confirmer.",
    CASH_CODE_INVALID: "Code de caisse incorrect.",
    CASH_CODE_LOCKED: "Trop de tentatives. Réessayez dans 15 minutes.",
    REAUTH_REQUIRED: "Votre mot de passe n’a pas été confirmé.",
    BUSINESS_CONFLICT: "La situation a changé. Vérifiez la période ou le reçu avant de recommencer.",
    FORBIDDEN: "Vous ne pouvez pas effectuer cette opération.",
  };
  return { ok: false as const, message: messages[result.code ?? ""] ??
    (result.failure === "uncertain-mutation" ? "Confirmation indisponible. Réessayez la même opération pour vérifier son résultat." : "Opération indisponible. Vérifiez votre accès et réessayez.") };
}

export async function configureCode(org: string, pin: string, password: string) {
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, method: "POST", path: "/payments/cash-code",
    body: { pin, password }, validateResponse: value => {
      if (record(value).configured !== true) throw Error("Missing confirmation");
      return true;
    } }));
}

export async function loadPeriod(org: string, id: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/membership-periods/" + id,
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
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/payments/" + id, validateResponse: receipt }));
}

export async function collectCash(org: string, key: string, periodId: string, amountMinor: string, pin: string) {
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/payments", method: "POST",
    idempotencyKey: key, body: { periodId, amountMinor, pin }, validateResponse: receipt }));
}

export async function reverseCash(org: string, key: string, id: string, reason: string, pin: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/payments/" + id + "/reversals",
    method: "POST", idempotencyKey: key, body: { reason, pin }, validateResponse: receipt }));
}

export async function renewalOptions(org: string, id: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/membership-deadlines/" + id + "/renewal",
    validateResponse: value => {
      const row = record(value);
      if (!Array.isArray(row.plans)) throw Error("Missing plans");
      return { start: string(row.start), planId: string(row.planId), plans: row.plans.map((value: unknown) => {
        const plan = record(value);
        if (typeof plan.months !== "number" || !Number.isSafeInteger(plan.months) || plan.months <= 0) throw Error("Invalid duration");
        return { id: string(plan.id), name: string(plan.name), price: string(plan.price), months: plan.months };
      }) };
    } }));
}

export async function renew(org: string, id: string, planId: string, startDate: string, endDate: string, price: string) {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: owner, path: "/membership-deadlines/" + id + "/renewal",
    method: "POST", body: { planId, startDate, endDate, price }, validateResponse: value => {
      const row = record(value);
      return { id: string(row.id), periodId: string(row.periodId) };
    } }));
}
