"use server";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { canFindReceipts, canReadMembers } from "../_lib/page-access";
import { memberResponseValidator } from "../members/contracts";
import { isReceiptNumber, receiptPageValidator } from "./contracts";

export async function refreshReceipt(organizationId: string, number: string) {
  if (!isReceiptNumber(number)) return null;
  const result = await requestCustomerApi({
    path: "/receipts?number=" + encodeURIComponent(number), organizationId,
    authorizeOrganization: canFindReceipts, validateResponse: receiptPageValidator({ number }),
  });
  return result.ok ? result.data.items[0] ?? null : null;
}

export async function receiptRecipient(organizationId: string, memberId: string) {
  const result = await requestCustomerApi({
    path: "/members/" + encodeURIComponent(memberId), organizationId,
    authorizeOrganization: canReadMembers, validateResponse: memberResponseValidator(organizationId,memberId),
  });
  return result.ok ? result.data.phone : null;
}
