import type { MeContextOrganization } from "@/lib/api/me-context";

export const WORKSPACE_PAGE_KEYS = [
  "dashboard",
  "members",
  "memberships",
  "plans",
  "promotions",
  "deadlines",
  "payments",
  "receipts",
  "cash-sessions",
  "sites",
  "staff",
  "announcements",
  "closures",
  "schedule",
  "roles",
  "messages",
  "gym",
  "subscription",
  "history",
  "report",
] as const;

export type WorkspacePageKey = (typeof WORKSPACE_PAGE_KEYS)[number];

const WORKSPACE_PAGE_LABELS: Record<WorkspacePageKey, string> = {
  dashboard: "Tableau de bord",
  members: "Membres",
  memberships: "Abonnements",
  plans: "Formules",
  promotions: "Promotions",
  deadlines: "Échéances",
  payments: "Caisse",
  receipts: "Reçus",
  "cash-sessions": "Ma caisse",
  sites: "Sites",
  staff: "Équipe",
  announcements: "Annonces",
  closures: "Fermetures",
  schedule: "Planning",
  roles: "Rôles",
  messages: "Messages WhatsApp",
  gym: "Ma salle",
  subscription: "Mon abonnement",
  history: "Historique",
  report: "Rapport mensuel",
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

export function canViewClosures(organization: MeContextOrganization): boolean {
  if (organization.role === "owner") return true;
  if (organization.status !== "active") return false;
  return customRoleHoldsAll(organization, ["closures.manage"]);
}

export function canViewDeadlines(organization: MeContextOrganization): boolean {
  if (organization.role === "owner") return true;
  if (organization.status !== "active") return false;
  return (
    organization.role === "manager" ||
    customRoleHoldsAll(organization, ["memberships.read", "members.read"])
  );
}

export function canFindReceipts(organization: MeContextOrganization): boolean {
  return organization.role === "owner" || organization.role === "manager" ||
    customRoleHoldsAll(organization, ["receipts.find"]) ||
    customRoleHoldsAll(organization, ["payments.read", "periods.read"]);
}

export function canCollectCashSessions(organization: MeContextOrganization): boolean {
  return organization.status === "active" && (organization.role === "owner" || organization.role === "manager" || customRoleHoldsAll(organization, ["payments.collect"]));
}

export function canUseCashSessions(organization: MeContextOrganization): boolean {
  return canCollectCashSessions(organization) || (organization.status === "active" && customRoleHoldsAll(organization, ["cash.handover.read"]));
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
    case "schedule":
      return organization.role === "owner" || (organization.status === "active" && (organization.role === "manager" || customRoleHoldsAll(organization, ["schedule.read"])));
    case "closures":
      return canViewClosures(organization);
    case "receipts":
      return canFindReceipts(organization);
    case "cash-sessions":
      return canUseCashSessions(organization);
    case "promotions":
    case "payments":
    case "sites":
    case "staff":
    case "announcements":
    case "roles":
    case "messages":
    case "gym":
    case "subscription":
    case "history":
    case "report":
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
    return "Votre rôle ne permet pas de voir les formules.";
  }
  if (
    page === "deadlines" &&
    organization &&
    organization.role !== "owner" &&
    organization.status !== "active"
  ) {
    return "Les échéances sont indisponibles tant que cette salle n’est pas active.";
  }
  return `Votre rôle ne donne pas accès à la page ${WORKSPACE_PAGE_LABELS[page]}.`;
}

export function pageRefusalMessage(
  page: WorkspacePageKey,
  organization: MeContextOrganization,
): string {
  if (page === "members" && canReadMembers(organization)) {
    return "Vous n’avez pas accès à cette salle ou à ce site.";
  }
  if (page === "deadlines" && canViewDeadlines(organization)) {
    return "Vous n’avez pas accès à cette vue des échéances ou à ce site.";
  }
  if (canOpenWorkspacePage(organization, page)) {
    return `Votre accès à la page ${WORKSPACE_PAGE_LABELS[page]} a changé. Rechargez la page et réessayez.`;
  }
  return pageAccessDeniedMessage(page, organization);
}

export function dashboardReturnHref(organizationId: string | null | undefined): string {
  if (typeof organizationId === "string" && UUID_PATTERN.test(organizationId)) {
    return `/dashboard?organization=${encodeURIComponent(organizationId.toLowerCase())}`;
  }
  return "/dashboard";
}
