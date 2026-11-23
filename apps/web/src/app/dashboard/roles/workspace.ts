import { redirect } from "next/navigation";

import {
  type CustomerApiRequester,
  type CustomerApiResult,
  type CustomerFailure,
} from "@/lib/api/customer-api";
import { type MeContextOrganization } from "@/lib/api/me-context";
import {
  validateStaffRolePermissionCatalog,
  type StaffRolePermissionCatalog,
} from "./contracts";

/**
 * Resolve the selected organization for the Owner role workspace (GYM-82).
 *
 * The `?organization=` value is only a routing hint: it is matched against
 * fresh `/v1/me/context`, and the context decides whether the caller may act
 * on that organization at all. A caller who is not an Owner of the selected
 * organization never reaches the role pages, so a direct URL is not a way
 * around the Owner boundary.
 *
 * The organization is never taken from the request as entitlement: the API
 * re-resolves the live membership for every call, so a membership that was
 * revoked after this page rendered denies the next request.
 */
export type RolesWorkspace =
  | { organizationId: string; organization: MeContextOrganization }
  | { failure: CustomerFailure };

export async function selectedRolesOrganization(
  organization: string | string[] | undefined,
  currentPath: string,
  request: CustomerApiRequester,
): Promise<RolesWorkspace> {
  const context = await request.getContext();
  if (!context.ok) {
    if (context.reason === "unauthenticated") redirect("/login");
    if (context.reason === "forbidden") redirect("/no-access");
    return { failure: "unavailable" };
  }
  const organizations = context.context.organizations;
  const first = organizations[0];
  if (!first) redirect("/no-access");
  const requested = typeof organization === "string" ? organization : undefined;
  if (requested === undefined) {
    if (organizations.length > 1) redirect("/select-organization");
    redirect(`${currentPath}?organization=${encodeURIComponent(first.id)}`);
  }
  const selected = organizations.find(
    (entry) => entry.id.toLowerCase() === requested.toLowerCase(),
  );
  if (!selected) return { failure: "forbidden" };
  // Role administration is Owner-only. The API enforces the same boundary on
  // every request; this only decides which state the page renders.
  if (selected.role !== "owner") return { failure: "forbidden" };
  return { organizationId: selected.id, organization: selected };
}

/** Load the permission catalogue for the selected organization. */
export async function loadRoleCatalog(
  organizationId: string,
  request: CustomerApiRequester,
): Promise<CustomerApiResult<StaffRolePermissionCatalog>> {
  return request<StaffRolePermissionCatalog>({
    path: "/staff-roles/permissions",
    organizationId,
    validateResponse: validateStaffRolePermissionCatalog,
  });
}
