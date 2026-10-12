/** Presentation state derived from a fresh, verified staff context. */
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
  readonly operationalSiteChoices: readonly MeContextSite[];
  readonly readContextSites: readonly MeContextSite[];
  readonly mayOfferSiteScopedWrites: boolean;
  readonly mayOfferPlanWrites: boolean;
  readonly mayOfferOrganizationPlanReads: boolean;
}

export function staffWorkspaceStateFor(
  organization: MeContextOrganization,
): StaffWorkspaceState {
  const active = organization.status === "active";
  const owner = organization.role === "owner";
  const sites = organization.sites;
  const capabilities = {
    operationalSiteChoices: active ? sites : [],
    readContextSites: organization.status === "suspended" && owner ? sites : [],
    mayOfferSiteScopedWrites: active && sites.length > 0,
    mayOfferPlanWrites: active && owner,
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
      description: "You can use the organization workspace and organization-wide read features. Site-scoped changes require an actual assignment.",
    };
  }

  if (owner && sites.length === 0) {
    return {
      ...capabilities,
      mode: "site-setup",
      title: "Site setup needed",
      description: "You can use the organization workspace and manage organization-level Plans. Site-scoped changes require a site.",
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
