/**
 * GYM-59 — Staff workspace presentation, derived from the selected organization
 * returned by fresh, verified GET /v1/me/context.
 *
 * This model is NOT authorization. Readable historical records remain unknown
 * until the relevant NestJS domain API answers; client-provided IDs and roles
 * cannot extend access. RLS and the API enforce all read/write permissions.
 *
 * The context's sites are operational choices for ACTIVE organizations only.
 * For suspended Owners, returned sites can provide read context. For suspended
 * Managers, empty operational sites do NOT establish that assignments or
 * historical records are absent.
 */
import type { MeContextOrganization, MeContextSite } from "../api/me-context.ts";

export type StaffWorkspaceMode =
  | "operational"
  | "site-setup"
  | "no-site-scope"
  | "read-only"
  | "awaiting-activation";

export interface StaffWorkspaceState {
  readonly mode: StaffWorkspaceMode;
  readonly title: string;
  readonly description: string;
  /** Sites returned by context for current operational selection; not a grant. */
  readonly operationalSiteChoices: readonly MeContextSite[];
  /** Suspended Owners' API-returned sites; not writable operational choices. */
  readonly readContextSites: readonly MeContextSite[];
  /** UI may offer Member/Membership changes only where a real site is present. */
  readonly mayOfferSiteScopedWrites: boolean;
  /** Plans are organization-scoped. Only active Owners may get write controls. */
  readonly mayOfferPlanWrites: boolean;
  /** Future Plan reading can have an organization-level entry for active staff. */
  readonly mayOfferOrganizationPlanReads: boolean;
}

export function staffWorkspaceStateFor(
  organization: MeContextOrganization,
): StaffWorkspaceState {
  const active = organization.status === "active";
  const owner = organization.role === "owner";
  // Site-scoped Member/Membership writes are API-enforced for legacy Owner and
  // Manager staff only; a custom role's write routes declare no action permission
  // yet (GYM-90/92), so the workspace must not offer them. Presentation only.
  const customRole = organization.role === "custom";
  const sites = organization.sites;
  const operationalSiteChoices = active ? sites : [];
  const readContextSites = organization.status === "suspended" && owner ? sites : [];

  const capabilities = {
    operationalSiteChoices,
    readContextSites,
    mayOfferSiteScopedWrites: active && !customRole && sites.length > 0,
    mayOfferPlanWrites: active && owner,
    // This signals navigation eligibility, not the existence of rows or
    // successful API authorization. Provisioning stays activation-first.
    mayOfferOrganizationPlanReads: organization.status !== "provisioning",
  };

  if (organization.status === "suspended") {
    return {
      ...capabilities,
      mode: "read-only",
      title: "Read-only workspace",
      description: owner
        ? "This organization is suspended. Changes are unavailable. The returned sites are read context only; domain APIs determine accessible records."
        : "This organization is suspended. Changes are unavailable. An empty operational site list does not mean previous assignments or readable records are absent; domain APIs determine access.",
    };
  }

  if (organization.status === "provisioning") {
    return {
      ...capabilities,
      mode: "awaiting-activation",
      title: "Awaiting organization activation",
      description: "This organization is not operational yet. No site-scoped or Plan changes are available until activation.",
    };
  }

  if (!owner && sites.length === 0) {
    return {
      ...capabilities,
      mode: "no-site-scope",
      title: "No assigned site scope",
      description: "You can use the organization workspace and future organization-wide Plan reads. Site-scoped Member and Membership changes require an actual assignment.",
    };
  }

  if (owner && sites.length === 0) {
    return {
      ...capabilities,
      mode: "site-setup",
      title: "Site setup needed",
      description: "You can use the organization workspace and manage organization-level Plans. Site-scoped Member and Membership changes require a site.",
    };
  }

  return {
    ...capabilities,
    mode: "operational",
    title: "Operational workspace",
    description: owner
      ? "Site-scoped changes apply only within authorized organization sites."
      : "Site-scoped changes apply only within your assigned sites. Plan changes remain Owner-only.",
  };
}
