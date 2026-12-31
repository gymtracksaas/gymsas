"use server";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { canReadMembers } from "../_lib/page-access";
import { memberFullName, validUuid } from "./contracts";
import { memberProfileValidator } from "./profile-reminders";

export async function checkInsuranceReminder(organizationId: string, memberId: string) {
  if (typeof organizationId !== "string" || !validUuid(organizationId)
    || typeof memberId !== "string" || !validUuid(memberId)) return null;
  const result = await requestCustomerApi({
    path: `/members/${memberId.toLowerCase()}?include=profile`,
    organizationId,
    authorizeOrganization: canReadMembers,
    validateResponse: memberProfileValidator(organizationId, memberId),
  });
  if (!result.ok) {
    return ["not-found", "forbidden", "unauthenticated", "organization-inactive"].includes(result.failure)
      ? "access-changed" : null;
  }
  const member = result.data;
  return {
    siteId: member.siteId,
    name: memberFullName(member),
    phone: member.phone,
    due: member.insuranceDue === true,
    summary: member.insuranceSummary,
  };
}
