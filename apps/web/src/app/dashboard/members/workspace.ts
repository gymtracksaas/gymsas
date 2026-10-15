import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";
import type { CustomerFailure } from "@/lib/api/customer-api";
import { memberListHref } from "./contracts";

export async function selectedOrganization(
  organization: string | string[] | undefined,
  currentPath: string,
): Promise<{ organizationId: string | string[] } | { failure: CustomerFailure }> {
  if (organization !== undefined) return { organizationId: organization };
  const context = await getMeContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  const organizations = context.context.organizations;
  if (organizations.length === 0) redirect("/no-access");
  if (organizations.length > 1) redirect("/select-organization");
  const id = organizations[0].id;
  if (currentPath === "/dashboard/members") redirect(memberListHref(id));
  redirect(`${currentPath}?organization=${encodeURIComponent(id)}`);
}
