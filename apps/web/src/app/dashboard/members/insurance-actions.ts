"use server";

import { parseReceiptSnapshot, receiptNumberField } from '../deadlines/receipt-number';
import { type DetailedReceipt, parseDetailedReceipt } from "../receipts/contracts";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { validCalendarDate } from "../../../lib/api/timestamp";
import { canCollectCash } from "../deadlines/contracts";
import { isQuoteVersion } from "../_lib/quote";
import { message, record } from "../deadlines/checkout-response";

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const MINOR = /^[1-9][0-9]{0,11}$/;
type InsuranceDetails = { amountMinor: string; startsOn: string; endsOn: string | null; kind: "once" | "yearly" | "calendar" };
export type InsuranceAnswer =
  | { quote: InsuranceDetails & { version: string } }
  | { receipt: InsuranceDetails & { paymentId: string; recordedAt: string; receiptNumber?: string; detail?: DetailedReceipt } }
  | { status: "disabled" | "covered" | "unavailable" };

function details(value: Record<string, unknown>, amountMinor: unknown): InsuranceDetails {
  const { kind, startsOn, endsOn } = value;
  if (typeof amountMinor !== "string" || !MINOR.test(amountMinor) || (kind !== "once" && kind !== "yearly" && kind !== "calendar") ||
    !validCalendarDate(startsOn) || (endsOn !== null && (!validCalendarDate(endsOn) || endsOn < startsOn)) ||
    (kind === "once") !== (endsOn === null)) throw new Error("Invalid insurance response");
  return { kind, amountMinor, startsOn, endsOn };
}

export async function collectInsurance(org: string, memberId: string, siteId: string, key: string, version?: string, pin?: string) {
  if (![org, memberId, siteId, key].every(id => UUID.test(id)) ||
    (version !== undefined && !isQuoteVersion(version)) || (pin !== undefined && !/^\d{4}$/.test(pin))) {
    return { ok: false as const, message: "Informations incorrectes." };
  }
  return message(await requestCustomerApi<InsuranceAnswer>({
    organizationId: org, authorizeOrganization: canCollectCash, path: "/payments/insurance", method: "POST", idempotencyKey: key,
    body: { memberId, siteId, ...(version ? { quoteVersion: version } : {}), ...(pin ? { pin } : {}) },
    validateResponse(value) {
      const row = record(value);
      if (row.quote) {
        const quote = record(row.quote);
        if (!isQuoteVersion(quote.version)) throw new Error("Missing insurance quote");
        return { quote: { ...details(quote, quote.priceMinor), version: quote.version } };
      }
      if (row.receipt) {
        const receipt = record(row.receipt);
        if (receipt.memberId !== memberId || receipt.siteId !== siteId || typeof receipt.paymentId !== "string" ||
          !UUID.test(receipt.paymentId) || typeof receipt.recordedAt !== "string" || !Number.isFinite(Date.parse(receipt.recordedAt))) {
          throw new Error("Invalid insurance receipt");
        }
        const insurance = details(receipt, receipt.amountMinor);
        const detail = receipt.receiptSnapshot ? parseDetailedReceipt({
          ...parseReceiptSnapshot(receipt.receiptSnapshot), memberId,paymentId:receipt.paymentId,amountMinor:insurance.amountMinor,
          recordedAt:receipt.recordedAt,receivedAt:receipt.recordedAt,timezone:"Africa/Casablanca",membershipPaid:false,
          cancelledAt:null,replacementNumber:null,phone:null,
          lines:[{kind:"insurance",label:"Assurance",quantity:1,unitMinor:insurance.amountMinor,amountMinor:insurance.amountMinor,startsOn:insurance.startsOn,endsOn:insurance.endsOn}],
        }) : undefined;
        return { receipt: { ...insurance, paymentId: receipt.paymentId, recordedAt: receipt.recordedAt, ...receiptNumberField(receipt.receiptNumber), ...(detail ? {detail} : {}) } };
      }
      if (row.status === "covered" || row.status === "disabled" || row.status === "unavailable") return { status: row.status };
      throw new Error("Invalid insurance response");
    },
  }));
}
