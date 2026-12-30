"use server";

import { feeFields, type FeeFields } from '../_lib/fee-confirmation.ts';
import { requestCustomerApi, type CustomerApiResult } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { validCalendarDate } from "../../../lib/api/timestamp.ts";

import { parseMembershipChanged, parseMembershipCreationSaved, type MembershipChanged } from "../_lib/membership-creation.ts";
import type { PaymentChoice } from "../_lib/membership-payment.ts";
import type { PriceChange } from "../_lib/price-change.ts";
import { parseQuoteChange, type QuoteChange } from "../_lib/quote.ts";
import { invalid, message, record, organizationSite, safeId, sitedReceipt, siteReceipt, type CheckoutOutcome, type PaymentReceipt } from "./checkout-response";
import { canCancelUnpaidMembership, canCollectCash, canCorrectImportedCoverage, canRenewWithCollect, canRenewWithoutCollect, canSettleMembershipWithCollect, canSettleMembershipWithoutCollect } from "./contracts";
import { withRecordedAtText, type ReceiptSummary } from "./receipt";
import { parseRenewalResult, type RenewalResult } from "./renewal-contract";
import { renewalAttemptBody, type RenewalAttempt } from "./renewal-attempt";

const ownerOnly = (organization: MeContextOrganization) =>
  organization.status === "active" && organization.role === "owner";
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export async function configureCode(org: string, pin: string, password: string): Promise<CheckoutOutcome<true>> {
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, method: "POST", path: "/payments/cash-code",
    body: { pin, password }, validateResponse: value => {
      if (record(value).configured !== true) throw Error("Missing confirmation");
      return true as const;
    } }));
}

function quoteRefusal(change: QuoteChange, organization: MeContextOrganization): Extract<CheckoutOutcome<never>, { ok: false }> {
  const siteName = organizationSite(organization, change.siteId)?.name;
  return { ok: false, message: "", quoteChange: siteName ? { ...change, siteName } : change };
}

function timedReceipt(result: CustomerApiResult<ReturnType<typeof sitedReceipt>>): CheckoutOutcome<PaymentReceipt> {
  if (!result.ok) return message(result);
  const { data, siteId, hiddenSite } = result.data;
  const site = organizationSite(result.organization, siteId) ?? hiddenSite;
  return { ok: true, data: site ? siteReceipt(data, site) : data };
}

function timedSummary(receipt: ReceiptSummary, organization: MeContextOrganization): ReceiptSummary {
  return withRecordedAtText(receipt, organizationSite(organization, receipt.site.id)?.timezone);
}

export async function collectCash(org: string, key: string, periodId: string, amountMinor: string, pin: string | null,
  quoteVersion?: string, priceChange?: PriceChange, fees?: FeeFields): Promise<CheckoutOutcome<PaymentReceipt>> {
  const result = await requestCustomerApi({ organizationId: org, authorizeOrganization: canCollectCash, path: "/payments", method: "POST",
    idempotencyKey: key, body: { periodId, amountMinor, ...feeFields(fees ?? {}), ...(quoteVersion ? { quoteVersion } : {}), ...(priceChange ? { priceChange } : {}), ...(pin === null ? {} : { pin }) },
    validateResponse: (value) => {
      const change = parseQuoteChange(value);
      return change ? { change } : { change, receipt: sitedReceipt(value) };
    } });
  if (!result.ok) return message(result);
  if (result.data.change) return quoteRefusal(result.data.change, result.organization);
  return timedReceipt({ ...result, data: result.data.receipt });
}

export async function reverseCash(org: string, key: string, id: string, reason: string, pin: string | null): Promise<CheckoutOutcome<PaymentReceipt>> {
  if (!safeId(id)) return invalid;
  return timedReceipt(await requestCustomerApi({ organizationId: org, authorizeOrganization: ownerOnly, path: "/payments/" + id + "/reversals",
    method: "POST", idempotencyKey: key, body: pin === null ? { reason } : { reason, pin }, validateResponse: value => {
      const confirmation = sitedReceipt(value);
      if (confirmation.data.id.toLowerCase() !== id.toLowerCase() || typeof record(record(value).reversal).reversedAt !== "string") {
        throw Error("Missing reversal confirmation");
      }
      return confirmation;
    } }));
}

export async function returnCash(
  org: string,
  key: string,
  id: string,
  given: { amountMinor: string; staffMembershipId: string; source: "drawer" | "other" },
  pin: string | null,
): Promise<CheckoutOutcome<{ returned: true }>> {
  if (!safeId(id) || !UUID.test(key) || !safeId(given.staffMembershipId)) return invalid;
  const { amountMinor, staffMembershipId, source } = given;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: ownerOnly, path: `/payments/${id}/returns`,
    method: "POST", idempotencyKey: key, body: { amountMinor, staffMembershipId, source, ...(pin === null ? {} : { pin }) },
    validateResponse: (value) => {
      const payment = record(value);
      if (typeof payment.id !== "string" || payment.id.toLowerCase() !== id.toLowerCase()) throw Error("Wrong returned payment");
      record(record(payment.cashReturn).returned);
      return { returned: true as const };
    } }));
}

export async function replacePayment(
  org: string,
  key: string,
  id: string,
  terms: { planId: string; startDate: string; endDate: string; price: string; heldMinor: string },
  pin: string | null,
): Promise<CheckoutOutcome<{ paymentId: string } | { membershipChanged: MembershipChanged }>> {
  if (!safeId(id) || !UUID.test(key) || !safeId(terms.planId) || !PRICE.test(terms.price)) return invalid;
  const { planId, startDate, endDate, price, heldMinor } = terms;
  return message(await requestCustomerApi({ organizationId: org, authorizeOrganization: ownerOnly, path: `/payments/${id}/replacements`,
    method: "POST", idempotencyKey: key, body: { planId, startDate, endDate, price, heldMinor, ...(pin === null ? {} : { pin }) },
    validateResponse: (value) => {
      const answer = record(value);
      if (answer.membershipChanged !== undefined) return { membershipChanged: parseMembershipChanged(answer.membershipChanged) };
      const payment = record(answer.payment);
      if (typeof payment.id !== "string" || !UUID.test(payment.id) ||
        typeof payment.replacesPaymentId !== "string" || payment.replacesPaymentId.toLowerCase() !== id.toLowerCase()) {
        throw Error("Missing replacement confirmation");
      }
      return { paymentId: payment.id };
    } }));
}

export async function renew(org: string, key: string, id: string, attempt: RenewalAttempt, pin: string | null): Promise<CheckoutOutcome<RenewalResult>> {
  if (!safeId(id) || !UUID.test(key)) return invalid;
  const result = await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: attempt.payment === "cash" || attempt.includeInsurance === true || !!attempt.feeSelections?.length ? canRenewWithCollect : canRenewWithoutCollect,
    path: "/membership-deadlines/" + id + "/renewal",
    method: "POST",
    idempotencyKey: key,
    body: renewalAttemptBody(attempt, pin),
    validateResponse: (value) => parseRenewalResult(value, attempt.payment),
  });
  if (!result.ok) return result.failure === "conflict"
    ? { ok: false, message: "Un abonnement non annulé existe déjà pour ce membre et cette formule sur ces dates. Choisissez d’autres dates ou une autre formule." }
    : message(result);
  if (result.data.kind === "changed") {
    const change = result.data.membershipChanged;
    const siteName = organizationSite(result.organization, change.siteId)?.name;
    return { ok: true, data: { kind: "changed", membershipChanged: siteName ? { ...change, siteName } : change } };
  }
  const { receipt } = result.data;
  return { ok: true, data: { ...result.data, receipt: receipt ? timedSummary(receipt, result.organization) : null } };
}

export interface SettlementAttempt {
  price: string;
  payment: PaymentChoice;
  quoteVersion?: string;
  priceChange?: PriceChange;
}

export async function settleMembership(
  org: string,
  key: string,
  membershipId: string,
  attempt: SettlementAttempt,
  pin: string | null,
): Promise<CheckoutOutcome<{ id: string; periodId: string; receipt: ReceiptSummary | null }>> {
  if (!safeId(membershipId) || !UUID.test(key) || !PRICE.test(attempt.price) ||
      (attempt.payment !== "cash" && attempt.payment !== "later")) return invalid;
  const result = await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: attempt.payment === "cash" ? canSettleMembershipWithCollect : canSettleMembershipWithoutCollect,
    path: `/memberships/${membershipId}/settlement`,
    method: "POST",
    idempotencyKey: key,
    body: {
      price: attempt.price,
      payment: attempt.payment,
      ...(attempt.quoteVersion ? { quoteVersion: attempt.quoteVersion } : {}),
      ...(attempt.priceChange ? { priceChange: attempt.priceChange } : {}),
      ...(pin && attempt.payment === "cash" ? { pin } : {}),
    },
    validateResponse: (value) => {
      const change = parseQuoteChange(value);
      if (change) return { change };
      const saved = parseMembershipCreationSaved(value, attempt.payment);
      if (saved.id.toLowerCase() !== membershipId.toLowerCase()) throw new Error("Wrong membership settlement");
      return { change, saved };
    },
  });
  if (!result.ok) return result.failure === "conflict"
    ? { ok: false, message: "Les dates de cet abonnement ne correspondent plus à la formule, ou un montant existe déjà. Rien n’a été modifié." }
    : message(result);
  if (result.data.change) return quoteRefusal(result.data.change, result.organization);
  const { saved } = result.data;
  const { receipt } = saved;
  return { ok: true, data: { ...saved, receipt: receipt ? timedSummary(receipt, result.organization) : null } };
}

export async function cancelUnpaidMembership(
  org: string,
  key: string,
  membershipId: string,
  reason: string,
): Promise<CheckoutOutcome<{ id: string; status: "cancelled" }>> {
  const trimmed = reason.trim();
  if (!safeId(membershipId) || !UUID.test(key) || !trimmed || trimmed.length > 500) return invalid;
  const result = await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: canCancelUnpaidMembership,
    path: `/memberships/${membershipId}/cancel-unpaid`,
    method: "POST",
    idempotencyKey: key,
    body: { reason: trimmed },
    validateResponse: (value) => {
      const row = record(value);
      if (typeof row.id !== "string" || row.id.toLowerCase() !== membershipId.toLowerCase() || row.status !== "cancelled") {
        throw new Error("Invalid cancellation");
      }
      return { id: row.id, status: "cancelled" as const };
    },
  });
  if (!result.ok) {
    return result.failure === "conflict"
      ? { ok: false, message: "Cet abonnement ne peut plus être annulé : un paiement existe déjà ou aucun montant non payé n’est à annuler. Rien n’a été modifié." }
      : message(result);
  }
  return { ok: true, data: result.data };
}

export async function correctImportedCoverage(
  org: string,
  key: string,
  membershipId: string,
  expectedEndDate: string,
  endDate: string,
  reason: string,
): Promise<CheckoutOutcome<{ id: string; endDate: string }>> {
  const trimmed = reason.trim();
  if (!safeId(membershipId) || !UUID.test(key) || !validCalendarDate(expectedEndDate) || !validCalendarDate(endDate) ||
    !trimmed || trimmed.length > 500) return invalid;
  const result = await requestCustomerApi({
    organizationId: org,
    authorizeOrganization: canCorrectImportedCoverage,
    path: `/memberships/${membershipId}/correct-import`,
    method: "POST",
    idempotencyKey: key,
    body: { expectedEndDate, endDate, reason: trimmed },
    validateResponse: (value) => {
      const row = record(value);
      if (typeof row.id !== "string" || row.id.toLowerCase() !== membershipId.toLowerCase() ||
        typeof row.endDate !== "string" || !validCalendarDate(row.endDate)) {
        throw new Error("Invalid import correction");
      }
      return { id: row.id, endDate: row.endDate };
    },
  });
  if (!result.ok) {
    return result.failure === "conflict"
      ? { ok: false, message: "Cette date ne peut plus être corrigée : la date a changé ou la nouvelle date chevauche un autre abonnement. Rien n’a été modifié." }
      : message(result);
  }
  return { ok: true, data: result.data };
}
