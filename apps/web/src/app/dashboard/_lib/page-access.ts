import type { MeContextOrganization } from "@/lib/api/me-context";

export const WORKSPACE_PAGE_KEYS = [
  "dashboard",
  "members",
  "memberships",
  "plans",
  "deadlines",
  "payments",
  "sites",
  "staff",
  "announcements",
  "roles",
] as const;

export type WorkspacePageKey = (typeof WORKSPACE_PAGE_KEYS)[number];

export const WORKSPACE_PAGE_LABELS: Record<WorkspacePageKey, string> = {
  dashboard: "Dashboard",
  members: "Members",
  memberships: "Memberships",
  plans: "Plans",
  deadlines: "Échéances",
  payments: "Caisse",
  sites: "Sites",
  staff: "Staff",
  announcements: "Annonces",
  roles: "Roles",
};

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function customRoleHoldsAll(
  organization: MeContextOrganization,
  permissions: readonly string[],
): boolean {
  if (organization.role !== "custom") return false;
  const granted = organization.customRole?.permissions ?? [];
  return permissions.every((permission) => granted.includes(permission));
}

export function canReadMembers(organization: MeContextOrganization): boolean {
  return organization.role !== "custom" || customRoleHoldsAll(organization, ["members.read"]);
}

export function canReadMemberships(organization: MeContextOrganization): boolean {
  return organization.role !== "custom" || customRoleHoldsAll(organization, ["memberships.read"]);
}

export function canReadPlans(organization: MeContextOrganization): boolean {
  return organization.role !== "custom" || customRoleHoldsAll(organization, ["plans.read"]);
}

export function canViewDeadlines(organization: MeContextOrganization): boolean {
  if (organization.role === "owner") return true;
  if (organization.status !== "active") return false;
  return (
    organization.role === "manager" ||
    customRoleHoldsAll(organization, ["memberships.read", "members.read"])
  );
}

export function canOpenWorkspacePage(
  organization: MeContextOrganization,
  page: WorkspacePageKey,
): boolean {
  switch (page) {
    case "dashboard":
      return true;
    case "members":
      return canReadMembers(organization);
    case "memberships":
      return canReadMemberships(organization);
    case "plans":
      return canReadPlans(organization);
    case "deadlines":
      return canViewDeadlines(organization);
    case "payments":
    case "sites":
    case "staff":
    case "announcements":
    case "roles":
      return organization.role === "owner";
  }
}

export function allowedWorkspacePages(
  organization: MeContextOrganization,
): readonly WorkspacePageKey[] {
  return WORKSPACE_PAGE_KEYS.filter((page) => canOpenWorkspacePage(organization, page));
}

export function pageAccessDeniedMessage(
  page: WorkspacePageKey,
  organization?: MeContextOrganization,
): string {
  if (page === "plans") {
    return "Your role does not include permission to view membership plans.";
  }
  if (
    page === "deadlines" &&
    organization &&
    organization.role !== "owner" &&
    organization.status !== "active"
  ) {
    return "Échéances is unavailable while this organization is inactive.";
  }
  return `Your role does not include access to ${WORKSPACE_PAGE_LABELS[page]}.`;
}

export function pageRefusalMessage(
  page: WorkspacePageKey,
  organization: MeContextOrganization,
): string {
  if (page === "members" && canReadMembers(organization)) {
    return "You do not have access to this organization or site.";
  }
  if (page === "deadlines" && canViewDeadlines(organization)) {
    return "You do not have access to this Échéances view or site.";
  }
  if (canOpenWorkspacePage(organization, page)) {
    return `Your access to ${WORKSPACE_PAGE_LABELS[page]} changed. Reload the page and try again.`;
  }
  return pageAccessDeniedMessage(page, organization);
}

export function dashboardReturnHref(organizationId: string | null | undefined): string {
  if (typeof organizationId === "string" && UUID_PATTERN.test(organizationId)) {
    return `/dashboard?organization=${encodeURIComponent(organizationId.toLowerCase())}`;
  }
  return "/dashboard";
}
