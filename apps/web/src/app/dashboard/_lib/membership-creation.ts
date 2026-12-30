import { parseFeeConfirmation, type FeeConfirmation } from './fee-confirmation.ts';
import { validCalendarDate } from "../../../lib/api/timestamp.ts";
import { parseReceiptSummary, type ReceiptSummary } from "../deadlines/receipt.ts";
import type { PaymentChoice } from "./membership-payment.ts";
import { offersField, type PlanOffer } from "./offers.ts";
import { quoteField, type Quote } from "./quote.ts";
import { parseInsuranceConfirmation, type InsuranceConfirmation } from "./insurance-confirmation.ts";

export interface MembershipChanged {
  planId: string;
  planName: string;
  price: string;
  startDate: string;
  endDate: string;
  planActive: boolean;
  siteId?: string;
  siteName?: string;
  quote?: Quote;
  offerId?: string | null;
  offers?: PlanOffer[];
  feeConfirmation?: FeeConfirmation;
  insuranceConfirmation?: InsuranceConfirmation;
}

export function withConfirmedChange<State extends { membershipChanged?: MembershipChanged; confirmedChange?: MembershipChanged }>(
  previous: State,
  next: State,
): State {
  const confirmedChange = next.membershipChanged ?? previous.confirmedChange;
  return confirmedChange ? { ...next, confirmedChange } : next;
}

export interface MembershipCreationResult {
  id: string;
  periodId: string;
  receipt: ReceiptSummary | null;
}

export type MembershipCreationAnswer =
  | { kind: "saved"; id: string; periodId: string; receipt: ReceiptSummary | null }
  | { kind: "changed"; membershipChanged: MembershipChanged };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const PRICE = /^(0|[1-9][0-9]{0,9})\.[0-9]{2}$/;

function object(value: unknown, message: string): Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) throw new Error(message);
  return value as Record<string, unknown>;
}

export function parseMembershipChanged(value: unknown): MembershipChanged {
  const row = object(value, "invalid-changed-membership");
  const { planId, planName, price, startDate, endDate, planActive, siteId, offerId } = row;
  if (typeof planId !== "string" || !UUID.test(planId) || typeof planName !== "string" || !planName.trim() ||
    typeof price !== "string" || !PRICE.test(price) || !validCalendarDate(startDate) || !validCalendarDate(endDate) ||
    endDate < startDate || typeof planActive !== "boolean" ||
    (siteId !== undefined && (typeof siteId !== "string" || !UUID.test(siteId))) ||
    (offerId !== undefined && offerId !== null && (typeof offerId !== "string" || !UUID.test(offerId)))) {
    throw new Error("invalid-changed-membership");
  }
  return {
    planId, planName, price, startDate, endDate, planActive,
    ...(siteId === undefined ? {} : { siteId }), ...quoteField(row.quote),
    ...(offerId === undefined ? {} : { offerId }), ...offersField(row.offers),
    ...(row.feeConfirmation === undefined ? {} : { feeConfirmation: parseFeeConfirmation(row.feeConfirmation) }),
    ...(row.insuranceConfirmation === undefined ? {} : { insuranceConfirmation: parseInsuranceConfirmation(row.insuranceConfirmation) }),
  };
}

function receiptFor(value: unknown, payment: PaymentChoice | null): ReceiptSummary | null {
  if (value === null) {
    if (payment !== "later") throw new Error("Missing payment receipt");
    return null;
  }
  const receipt = parseReceiptSummary(value);
  if (payment === "later" && (!(receipt.insurance || receipt.fees?.length) || receipt.insurance?.membershipPaid || receipt.membershipPaid === true)) throw new Error("Unexpected payment receipt");
  return receipt;
}

export function parseMembershipCreationSaved(value: unknown, payment: PaymentChoice | null): MembershipCreationResult {
  const row = object(value, "invalid-created-membership");
  if (typeof row.id !== "string" || !UUID.test(row.id) || typeof row.periodId !== "string" || !UUID.test(row.periodId) ||
    !Object.hasOwn(row, "receipt")) {
    throw new Error("invalid-created-membership");
  }
  return { id: row.id, periodId: row.periodId, receipt: receiptFor(row.receipt, payment) };
}

export function parseMembershipCreationAnswer(value: unknown, payment: PaymentChoice): MembershipCreationAnswer {
  const row = object(value, "invalid-created-membership");
  if (Object.hasOwn(row, "membershipChanged")) {
    return { kind: "changed", membershipChanged: parseMembershipChanged(row.membershipChanged) };
  }
  return { kind: "saved", ...parseMembershipCreationSaved(row, payment) };
}
