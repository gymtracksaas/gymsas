/** Query parameters select from fresh verified context; they never grant access. */
import type { MeContextOrganization } from "../api/me-context.ts";

export type StaffOrganizationSelection =
  | { readonly kind: "no-membership" }
  | { readonly kind: "choose" }
  | { readonly kind: "invalid" }
  | { readonly kind: "selected"; readonly organization: MeContextOrganization };

export function resolveStaffOrganization(
  organizations: readonly MeContextOrganization[],
  requested: string | string[] | undefined,
): StaffOrganizationSelection {
  if (organizations.length === 0) return { kind: "no-membership" };
  if (requested !== undefined &&
    (typeof requested !== "string" || requested.length === 0 || requested.trim() !== requested)) {
    return { kind: "invalid" };
  }
  if (organizations.length === 1) {
    const organization = organizations[0];
    return requested === undefined || requested === organization.id
      ? { kind: "selected", organization }
      : { kind: "invalid" };
  }
  if (requested === undefined) return { kind: "choose" };
  const organization = organizations.find((entry) => entry.id === requested);
  return organization ? { kind: "selected", organization } : { kind: "invalid" };
}

export function isGenuinelyUnassignedActiveManager(
  organization: MeContextOrganization,
): boolean {
  return organization.role === "manager" &&
    organization.status === "active" &&
    organization.sites.length === 0;
}
