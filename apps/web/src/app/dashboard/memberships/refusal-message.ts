import { getMeContext } from "@/lib/api/me-context";
import type { CustomerApiRequester, CustomerFailure } from "@/lib/api/customer-api";
import { membershipFailureMessage, type MembershipCapability, type MembershipRequest } from "./contracts";

export async function membershipRefusalMessage(
  failure: CustomerFailure,
  organizationId: string | string[] | undefined,
  capability: MembershipCapability,
  request: MembershipRequest = {},
  api?: CustomerApiRequester,
): Promise<string> {
  if (failure !== "forbidden" || typeof organizationId !== "string") {
    return membershipFailureMessage(failure);
  }
  const context = await (api ? api.getContext() : getMeContext());
  if (!context.ok) return membershipFailureMessage(failure);
  const organization = context.context.organizations.find(
    (item) => item.id.toLowerCase() === organizationId.toLowerCase(),
  );
  if (!organization) return membershipFailureMessage(failure);
  return membershipFailureMessage(failure, { organization, capability, request });
}
