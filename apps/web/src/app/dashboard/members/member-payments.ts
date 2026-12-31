import type { MeContextOrganization } from "@/lib/api/me-context";
import { validUtcTimestamp } from "../../../lib/api/timestamp.ts";
import { formatSiteDateTime, MOROCCO_TIME_ZONE } from "../../../lib/format.ts";
import { feesTotal, parsePaidFees } from "../_lib/fee-confirmation.ts";
import { receiptNumberField } from "../deadlines/receipt-number.ts";
import { createResponseReaders, UUID } from "../deadlines/response-fields.ts";
import { parseListedCorrection, type ListedCorrection } from "../payments/correction-contract.ts";

export const MEMBER_PAYMENTS_LIMIT = 25;
export const MEMBER_PAYMENTS_PATH = "/dashboard/members/payments-read";

export type MemberPayment = { id: string; receiptNumber: string | null; periodId: string | null; amountMinor: string; insuranceAmountMinor: string | null; feesAmountMinor: string | null; receivedAtText: string; reversed: boolean; correction: ListedCorrection | null };
export type MemberPaymentsOutcome =
  | { result: "ready"; payments: MemberPayment[]; hasMore: boolean }
  | { result: "denied"; reason: "session" | "access" }
  | { result: "unavailable" };

const { record, string } = createResponseReaders({
  record: () => new Error("Invalid member payments"),
  field: () => new Error("Invalid member payment field"),
  date: () => new Error("Invalid member payment date"),
});

function uuid(value: unknown): string {
  const text = string(value);
  if (!UUID.test(text)) throw new Error("Invalid member payment identifier");
  return text;
}

function minorUnits(value: unknown): string {
  const text = string(value);
  if (!/^\d+$/.test(text)) throw new Error("Invalid member payment amount");
  return text;
}

function optional<T>(value: unknown, read: (value: unknown) => T): T | null {
  return value === null || value === undefined ? null : read(value);
}

export function parseMemberPaymentsRequest(value: unknown): { organizationId: string; memberId: string } | null {
  if (!value || typeof value !== "object") return null;
  const { organizationId, memberId } = value as Record<string, unknown>;
  return typeof organizationId === "string" && UUID.test(organizationId) && typeof memberId === "string" && UUID.test(memberId)
    ? { organizationId, memberId }
    : null;
}

export function memberPaymentsPage(memberId: string) {
  return (value: unknown) => {
    const { items, hasMore } = record(value);
    if (!Array.isArray(items) || items.length > MEMBER_PAYMENTS_LIMIT || typeof hasMore !== "boolean") {
      throw new Error("Invalid member payments");
    }
    return {
      hasMore,
      payments: items.map((item: unknown) => {
        const row = record(item);
        if (string(row.memberId).toLowerCase() !== memberId.toLowerCase() || !validUtcTimestamp(row.receivedAt) ||
          (row.reversal !== null && typeof row.reversal !== "object")) {
          throw new Error("Invalid member payment");
        }
        return {
          id: uuid(row.id),
          receiptNumber: receiptNumberField(row.receiptNumber).receiptNumber ?? null,
          periodId: optional(row.membershipPeriodId, uuid),
          amountMinor: minorUnits(row.amountMinor),
          insuranceAmountMinor: optional(row.insuranceAmountMinor, minorUnits),
          feesAmountMinor: optional(row.fees, fees => feesTotal(parsePaidFees(fees)).toString()),
          receivedAt: row.receivedAt,
          siteId: uuid(row.collectedSiteId ?? row.siteId),
          hiddenTimeZone: row.receiptDetails ? string(record(row.receiptDetails).timezone) : null,
          reversed: row.reversal !== null,
          correction: parseListedCorrection(row.correction),
        };
      }),
    };
  };
}

export function readyMemberPayments(
  page: ReturnType<ReturnType<typeof memberPaymentsPage>>,
  sites: MeContextOrganization["sites"],
): MemberPaymentsOutcome {
  return {
    result: "ready",
    hasMore: page.hasMore,
    payments: page.payments.map(({ id, receiptNumber, periodId, amountMinor, insuranceAmountMinor, feesAmountMinor, receivedAt, siteId, hiddenTimeZone, reversed, correction }) => {
      const timeZone = sites.find(site => site.id.toLowerCase() === siteId.toLowerCase())?.timezone ?? hiddenTimeZone ?? MOROCCO_TIME_ZONE;
      return { id, receiptNumber, periodId, amountMinor, insuranceAmountMinor, feesAmountMinor, receivedAtText: formatSiteDateTime(receivedAt, timeZone), reversed, correction };
    }),
  };
}

export function parseMemberPaymentsOutcome(value: unknown): MemberPaymentsOutcome {
  const row = record(value);
  if (row.result === "unavailable") return { result: "unavailable" };
  if (row.result === "denied") return { result: "denied", reason: row.reason === "session" ? "session" : "access" };
  if (row.result !== "ready" || !Array.isArray(row.payments) || typeof row.hasMore !== "boolean") {
    throw new Error("Invalid member payments");
  }
  return {
    result: "ready",
    hasMore: row.hasMore,
    payments: row.payments.map((item: unknown) => {
      const payment = record(item);
      if (typeof payment.reversed !== "boolean") throw new Error("Invalid member payment state");
      return {
        id: uuid(payment.id),
        receiptNumber: receiptNumberField(payment.receiptNumber).receiptNumber ?? null,
        periodId: optional(payment.periodId, uuid),
        amountMinor: minorUnits(payment.amountMinor),
        insuranceAmountMinor: optional(payment.insuranceAmountMinor, minorUnits),
        feesAmountMinor: optional(payment.feesAmountMinor, minorUnits),
        receivedAtText: string(payment.receivedAtText),
        reversed: payment.reversed,
        correction: parseListedCorrection(payment.correction),
      };
    }),
  };
}
