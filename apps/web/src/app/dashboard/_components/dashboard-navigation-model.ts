import type { StaffRole, WorkspaceAnnouncementSummary } from "@/lib/api/me-context";

export type DashboardNavKey =
  | "dashboard"
  | "members"
  | "memberships"
  | "plans"
  | "deadlines"
  | "payments"
  | "sites"
  | "staff"
  | "announcements"
  | "roles"
  | "switch-organization";

export interface DashboardNavItem {
  readonly key: DashboardNavKey;
  readonly label: string;
  readonly href: string;
}

export interface DashboardNavGroup {
  readonly id: "workspace" | "manage" | "organization";
  readonly label: string;
  readonly items: readonly DashboardNavItem[];
}

export interface DashboardNavigation {
  readonly groups: readonly DashboardNavGroup[];
  readonly utilities: readonly DashboardNavItem[];
}

export interface WorkspaceProjection {
  readonly siteScope?: string;
  readonly sessionRevision?: string | null;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly role: StaffRole;
  readonly customRoleName?: string;
  readonly signedInEmail: string | null;
  readonly organizationCount?: number;
  readonly showSwitchOrganization: boolean;
  readonly announcementSummary?: WorkspaceAnnouncementSummary | null;
  readonly accessFingerprint?: string;
}

export function sameWorkspaceProjection(
  previous: WorkspaceProjection | null,
  next: WorkspaceProjection,
): boolean {
  return previous !== null
    && previous.siteScope === next.siteScope
    && previous.sessionRevision === next.sessionRevision
    && previous.organizationId === next.organizationId
    && previous.organizationName === next.organizationName
    && previous.role === next.role
    && previous.customRoleName === next.customRoleName
    && previous.signedInEmail === next.signedInEmail
    && previous.organizationCount === next.organizationCount
    && previous.showSwitchOrganization === next.showSwitchOrganization
    && previous.accessFingerprint === next.accessFingerprint
    && previous.announcementSummary?.total === next.announcementSummary?.total
    && previous.announcementSummary?.important?.id === next.announcementSummary?.important?.id
    && (previous.announcementSummary === null) === (next.announcementSummary === null);
}

export function matchesWorkspaceSelection(
  projection: { organizationId: string; organizationCount?: number },
  params: Pick<URLSearchParams, "getAll">,
): boolean {
  const organizations = params.getAll("organization");
  if (organizations.length === 0) return projection.organizationCount === 1;
  return organizations.length === 1 && organizations[0]?.toLowerCase() === projection.organizationId.toLowerCase();
}

function dashboardHref(organizationId: string): string {
  return `/dashboard?organization=${encodeURIComponent(organizationId)}`;
}

export function dashboardNavigation({
  organizationId,
  role,
  organizationCount,
}: {
  organizationId: string;
  role: StaffRole;
  organizationCount: number;
}): DashboardNavigation {
  const href = (path: string) =>
    `${path}?organization=${encodeURIComponent(organizationId)}`;

  const workspace: DashboardNavItem[] = [
    { key: "dashboard", label: "Dashboard", href: dashboardHref(organizationId) },
  ];

  const manage: DashboardNavItem[] = [
    { key: "members", label: "Members", href: href("/dashboard/members") },
    { key: "memberships", label: "Memberships", href: href("/dashboard/memberships") },
    { key: "plans", label: "Plans", href: href("/dashboard/plans") },
    { key: "deadlines", label: "Échéances", href: href("/dashboard/deadlines") },
  ];

  const organization: DashboardNavItem[] =
    role === "owner"
      ? [
          { key: "payments", label: "Caisse", href: href("/dashboard/payments") },
          { key: "sites", label: "Sites", href: href("/dashboard/sites") },
          { key: "staff", label: "Staff", href: href("/dashboard/staff") },
          { key: "announcements", label: "Annonces", href: href("/dashboard/announcements") },
          { key: "roles", label: "Roles", href: href("/dashboard/roles") },
        ]
      : [];

  const utilities: DashboardNavItem[] = [];
  if (organizationCount > 1) {
    utilities.push({
      key: "switch-organization",
      label: `Switch organization (${organizationCount})`,
      href: "/select-organization",
    });
  }

  return {
    groups: [
      { id: "workspace", label: "Workspace", items: workspace },
      { id: "manage", label: "Manage", items: manage },
      ...(organization.length
        ? [{ id: "organization" as const, label: "Organization", items: organization }]
        : []),
    ],
    utilities,
  };
}
