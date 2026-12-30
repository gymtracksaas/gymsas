"use server";

import { parseReceiptSnapshot, receiptNumberField } from '../deadlines/receipt-number';
import { type DetailedReceipt, parseDetailedReceipt } from "../receipts/contracts";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { canCollectCash } from "../deadlines/contracts";
import { message, record, safeId } from "../deadlines/checkout-response";
import { feeFields, feesTotal, parseFeeConfirmation, parsePaidFees, type FeeFields, type FeeConfirmation, type PaidFee } from "../_lib/fee-confirmation";

export type FeeAnswer = { feeConfirmation: FeeConfirmation } | { receipt: { id: string; amountMinor: string; fees: PaidFee[]; receiptNumber?: string; detail?: DetailedReceipt } };

export async function collectFees(org: string, memberId: string, siteId: string, key: string, selection: FeeFields, pin?: string) {
  if (![org, memberId, siteId, key].every(safeId) || (pin !== undefined && !/^\d{4}$/.test(pin))) return { ok: false as const, message: "Informations incorrectes." };
  return message(await requestCustomerApi<FeeAnswer>({
    organizationId: org, authorizeOrganization: canCollectCash, path: "/payments/fees", method: "POST", idempotencyKey: key,
    body: { memberId, siteId, ...feeFields(selection), ...(pin ? { pin } : {}) },
    validateResponse(value) {
      const answer = record(value);
      if (answer.feeConfirmation !== undefined) return { feeConfirmation: parseFeeConfirmation(answer.feeConfirmation) };
      const receipt = record(answer.receipt);
      const fees = parsePaidFees(receipt.fees);
      if (typeof receipt.id !== "string" || !safeId(receipt.id) || receipt.memberId !== memberId || receipt.siteId !== siteId ||
        typeof receipt.amountMinor !== "string" || feesTotal(fees).toString() !== receipt.amountMinor || !fees.length) throw Error("Invalid fee receipt");
      const detail = receipt.receiptSnapshot ? parseDetailedReceipt({
        ...parseReceiptSnapshot(receipt.receiptSnapshot), memberId, paymentId:receipt.id, amountMinor:receipt.amountMinor,
        recordedAt:receipt.recordedAt, receivedAt:receipt.receivedAt, timezone:"Africa/Casablanca",
        membershipPaid:false, cancelledAt:null, replacementNumber:null, phone:null,
        lines:fees.map(fee => ({kind:"fee",label:fee.name,quantity:fee.quantity,unitMinor:fee.unitMinor,amountMinor:fee.amountMinor,startsOn:null,endsOn:null})),
      }) : undefined;
      return { receipt: { id: receipt.id, amountMinor: receipt.amountMinor, fees, ...receiptNumberField(receipt.receiptNumber), ...(detail ? {detail} : {}) } };
    },
  }));
}
