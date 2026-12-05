import { redirect } from "next/navigation";

import { getMeContext } from "@/lib/api/me-context";
import type { CustomerApiRequester, CustomerFailure } from "@/lib/api/customer-api";
import { staffListHref } from "./contracts";

/**
 * Resolve the selected organization for the staff workspace.
 *
 * The `?organization=` value is validated against fresh `/v1/me/context` on the
 * caller's next API request, so this only decides routing. A deactivated staff
 * member has no organization in that context and is redirected to the existing
 * zero-access state rather than shown a stale or empty workspace.
 */
export async function selectedStaffOrganization(
  organization: string | string[] | undefined,
  currentPath: string,
  request?: CustomerApiRequester,
): Promise<{ organizationId: string | string[] } | { failure: CustomerFailure }> {
  if (organization !== undefined) return { organizationId: organization };
  const context = await (request ? request.getContext() : getMeContext());
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  const organizations = context.context.organizations;
  if (organizations.length === 0) redirect("/no-access");
  if (organizations.length > 1) redirect("/select-organization");
  const id = organizations[0].id;
  if (currentPath === "/dashboard/staff") redirect(staffListHref(id));
  redirect(`${currentPath}?organization=${encodeURIComponent(id)}`);
}
