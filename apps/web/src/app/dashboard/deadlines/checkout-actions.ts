"use server";

import { requestCustomerApi } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";

import { cashCodeCopy, type CashCodeLocale } from "./cash-code-copy.ts";
import { invalid, message, receipt, record, safeId, type CheckoutOutcome } from "./checkout-response";
import { canCollectCash, canRenewWithCollect } from "./contracts";
import { parseRenewalResult } from "./renewal-contract";
import { renewalAttemptBody, type RenewalAttempt } from "./renewal-attempt";

const ownerOnly = (organization: MeContextOrganization) =>
  organization.status === "active" && organization.role === "owner";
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

export async function collectCash(org: string, key: string, periodId: string, amountMinor: string, pin: string | null) {
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, path: "/payments", method: "POST",
    idempotencyKey: key, body: pin === null ? { periodId, amountMinor } : { periodId, amountMinor, pin }, validateResponse: receipt }));
}

export async function reverseCash(org: string, key: string, id: string, reason: string, pin: string | null): Promise<CheckoutOutcome<ReturnType<typeof receipt>>> {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: ownerOnly, path: "/payments/" + id + "/reversals",
    method: "POST", idempotencyKey: key, body: pin === null ? { reason } : { reason, pin }, validateResponse: value => {
      const confirmation = receipt(value);
      if (confirmation.id.toLowerCase() !== id.toLowerCase() || typeof record(record(value).reversal).reversedAt !== "string") {
        throw Error("Missing reversal confirmation");
      }
      return confirmation;
    } }));
}

export async function renew(org: string, key: string, id: string, attempt: RenewalAttempt, pin: string | null): Promise<CheckoutOutcome<ReturnType<typeof parseRenewalResult>>> {
  if (!safeId(id)) return invalid;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canRenewWithCollect,
    path: "/membership-deadlines/" + id + "/renewal", method: "POST", idempotencyKey: key,
    body: renewalAttemptBody(attempt, pin), validateResponse: parseRenewalResult }));
}
