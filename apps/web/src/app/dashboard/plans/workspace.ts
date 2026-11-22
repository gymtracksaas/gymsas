import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";
import type { CustomerFailure, CustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { validPlanUuid } from "./contracts";

export async function ensurePlanSelection(
  organization: string | string[] | undefined,
  currentPath: string,
): Promise<{ failure: CustomerFailure } | null> {
  if (organization !== undefined) return null;
  const context = await getMeContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  if (context.context.organizations.length === 0) redirect("/no-access");
  if (context.context.organizations.length > 1) redirect("/select-organization");
  redirect(`${currentPath}?organization=${encodeURIComponent(context.context.organizations[0].id)}`);
}

export async function planWorkspace(
  organizationId: string | string[] | undefined,
  request?: CustomerApiRequester,
): Promise<{ organization: MeContextOrganization } | { failure: CustomerFailure }> {
  if (typeof organizationId !== "string" || !validPlanUuid(organizationId)) return { failure: "validation" };
  const context = await (request ? request.getContext() : getMeContext());
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  const organization = context.context.organizations.find((item) => item.id.toLowerCase() === organizationId.toLowerCase());
  return organization ? { organization } : { failure: "forbidden" };
}
