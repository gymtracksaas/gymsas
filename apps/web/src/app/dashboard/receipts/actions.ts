"use server";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { refusedOutcome, type RefusedOutcome } from "../_components/member-message/check";
import { canFindReceipts, canReadMembers } from "../_lib/page-access";
import { memberResponseValidator } from "../members/contracts";
import { isReceiptNumber, receiptPageValidator } from "./contracts";
import type { ReceiptCheck } from "./share-check";

export async function refreshReceipt(organizationId: string, number: string): Promise<ReceiptCheck> {
  if (!isReceiptNumber(number)) return { result: "denied", reason: "access" };
  const result = await requestCustomerApi({
    path: "/receipts?number=" + encodeURIComponent(number), organizationId,
    authorizeOrganization: canFindReceipts, validateResponse: receiptPageValidator({ number }),
  });
  if (!result.ok) return refusedOutcome(result.failure);
  const [receipt] = result.data.items;
  return receipt ? { result: "ready", receipt } : { result: "denied", reason: "access" };
}

export async function receiptRecipient(organizationId: string, memberId: string): Promise<{ result: "ready"; phone: string | null } | RefusedOutcome> {
  const result = await requestCustomerApi({
    path: "/members/" + encodeURIComponent(memberId), organizationId,
    authorizeOrganization: canReadMembers, validateResponse: memberResponseValidator(organizationId,memberId),
  });
  return result.ok ? { result: "ready", phone: result.data.phone } : refusedOutcome(result.failure);
}
