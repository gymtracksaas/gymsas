import { redirect } from "next/navigation";
import { getMeContext } from "@/lib/api/me-context";
import type { CustomerApiRequester, CustomerFailure } from "@/lib/api/customer-api";
import { membershipFailureMessage, type MembershipCapability, type MembershipRequest } from "./contracts";

export async function selectedOrganization(value: string | string[] | undefined, path: string, api?: CustomerApiRequester): Promise<{ organizationId: string | string[] } | { failure: CustomerFailure }> {
  if (value !== undefined) return { organizationId: value };
  const context = await (api ? api.getContext() : getMeContext());
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  if (context.context.organizations.length === 0) redirect("/no-access");
  if (context.context.organizations.length > 1) redirect("/select-organization");
  const id = context.context.organizations[0].id;
  redirect(`${path}?organization=${encodeURIComponent(id)}`);
}

/**
 * The user-visible message for a refused membership operation.
 *
 * The effective permission context decides the words: a caller that holds the
 * grants the route requires is never told it has no access to the
 * organization. The context is resolved on the failure path only, and an
 * unreadable context falls back to the generic wording instead of inventing an
 * authorization conclusion. The request states what it asked for, because a
 * read that names a member is refused for the member read.
 */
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
