/**
 * Workspace routing over a freshly resolved, verified staff context.
 * Query parameters are selection hints only, never authorization evidence.
 * This module is pure and has no browser state, transport or caching.
 */
import type { MeContextOrganization } from "../api/me-context.ts";

export type StaffOrganizationSelection =
  | { readonly kind: "no-membership" }
  | { readonly kind: "choose" }
  | { readonly kind: "invalid" }
  | { readonly kind: "selected"; readonly organization: MeContextOrganization };

/**
 * One organization may be selected implicitly from the verified API result.
 * Multiple organizations require a single exact ID. Repeated or malformed
 * parameters never select the first value and never grant access.
 */
export function resolveStaffOrganization(
  organizations: readonly MeContextOrganization[],
  requested: string | string[] | undefined,
): StaffOrganizationSelection {
  if (organizations.length === 0) return { kind: "no-membership" };
  if (
    requested !== undefined &&
    (typeof requested !== "string" || requested.length === 0 || requested.trim() !== requested)
  ) {
    return { kind: "invalid" };
  }

  if (organizations.length === 1) {
    const organization = organizations[0];
    if (requested === undefined || requested === organization.id) {
      return { kind: "selected", organization };
    }
    return { kind: "invalid" };
  }

  if (requested === undefined) return { kind: "choose" };
  const organization = organizations.find((entry) => entry.id === requested);
  return organization ? { kind: "selected", organization } : { kind: "invalid" };
}

/** An active Manager with genuinely no operational assignments, not a denied account. */
export function isGenuinelyUnassignedActiveManager(
  organization: MeContextOrganization,
): boolean {
  return organization.role === "manager" &&
    organization.status === "active" &&
    organization.sites.length === 0;
}
