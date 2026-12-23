import type { StaffRole, WorkspaceAnnouncement, WorkspaceAnnouncementSummary } from "@/lib/api/me-context";
import type { WorkspacePageKey } from "../_lib/page-access";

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
  readonly allowedPages?: readonly WorkspacePageKey[];
}

const ANNOUNCEMENT_EXPIRY_TOLERANCE_MS = 1_000;

export interface ReceivedAnnouncementSummary extends WorkspaceAnnouncementSummary {
  readonly receivedAt: number;
  readonly expiresAt: number | null;
}

export function receivedAnnouncementSummary(
  summary: WorkspaceAnnouncementSummary | null | undefined,
  now: number,
): ReceivedAnnouncementSummary | null | undefined {
  if (!summary) return summary;
  return { ...summary, receivedAt: now, expiresAt: summary.refreshAfterMs ? now + summary.refreshAfterMs : null };
}

function isReceivedAnnouncementSummary(summary: WorkspaceAnnouncementSummary): summary is ReceivedAnnouncementSummary {
  return typeof (summary as Partial<ReceivedAnnouncementSummary>).receivedAt === "number";
}

export function announcementSchedule(summary: WorkspaceAnnouncementSummary, now: number) {
  if (isReceivedAnnouncementSummary(summary)) return { receivedAt: summary.receivedAt, expiresAt: summary.expiresAt };
  return { receivedAt: now, expiresAt: summary.refreshAfterMs ? now + summary.refreshAfterMs : null };
}

function sameImportantAnnouncement(previous: WorkspaceAnnouncement | null | undefined, next: WorkspaceAnnouncement | null | undefined) {
  if (!previous || !next) return previous === next;
  return previous.id === next.id && previous.title === next.title && previous.body === next.body
    && previous.publishedAt === next.publishedAt;
}

function sameExpiry(previous: number | null, next: number | null) {
  if (previous === null || next === null) return previous === next;
  return Math.abs(previous - next) <= ANNOUNCEMENT_EXPIRY_TOLERANCE_MS;
}

function sameAnnouncementSummary(
  previous: WorkspaceAnnouncementSummary | null | undefined,
  next: WorkspaceAnnouncementSummary | null | undefined,
): boolean {
  if (!previous || !next) return previous === next;
  return previous.total === next.total
    && sameImportantAnnouncement(previous.important, next.important)
    && (isReceivedAnnouncementSummary(previous) && isReceivedAnnouncementSummary(next)
      ? sameExpiry(previous.expiresAt, next.expiresAt)
      : previous.refreshAfterMs === next.refreshAfterMs);
}

function sameAllowedPages(
  previous: readonly WorkspacePageKey[] | undefined,
  next: readonly WorkspacePageKey[] | undefined,
): boolean {
  if (!previous || !next) return previous === next;
  if (previous.length !== next.length) return false;
  return previous.every((page, index) => page === next[index]);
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
    && sameAllowedPages(previous.allowedPages, next.allowedPages)
    && sameAnnouncementSummary(previous.announcementSummary, next.announcementSummary);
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
  allowedPages,
}: {
  organizationId: string;
  role: StaffRole;
  organizationCount: number;
  allowedPages?: readonly WorkspacePageKey[];
}): DashboardNavigation {
  const href = (path: string) =>
    `${path}?organization=${encodeURIComponent(organizationId)}`;

  const workspace: DashboardNavItem[] = [
    { key: "dashboard", label: "Dashboard", href: dashboardHref(organizationId) },
  ];

  const allowed = allowedPages ? new Set<DashboardNavKey>(allowedPages) : null;

  const manageAll: DashboardNavItem[] = [
    { key: "members", label: "Members", href: href("/dashboard/members") },
    { key: "memberships", label: "Memberships", href: href("/dashboard/memberships") },
    { key: "plans", label: "Plans", href: href("/dashboard/plans") },
    { key: "deadlines", label: "Échéances", href: href("/dashboard/deadlines") },
  ];
  const manage = allowed ? manageAll.filter((item) => allowed.has(item.key)) : manageAll;

  const organizationAll: DashboardNavItem[] =
    role === "owner"
      ? [
          { key: "payments", label: "Caisse", href: href("/dashboard/payments") },
          { key: "sites", label: "Sites", href: href("/dashboard/sites") },
          { key: "staff", label: "Staff", href: href("/dashboard/staff") },
          { key: "announcements", label: "Annonces", href: href("/dashboard/announcements") },
          { key: "roles", label: "Roles", href: href("/dashboard/roles") },
        ]
      : [];
  const organization = allowed
    ? organizationAll.filter((item) => allowed.has(item.key))
    : organizationAll;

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
      ...(manage.length
        ? [{ id: "manage" as const, label: "Manage", items: manage }]
        : []),
      ...(organization.length
        ? [{ id: "organization" as const, label: "Organization", items: organization }]
        : []),
    ],
    utilities,
  };
}
