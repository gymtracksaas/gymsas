import type { StaffRole, WorkspaceAnnouncement, WorkspaceAnnouncementSummary } from "@/lib/api/me-context";
import type { WorkspacePageKey } from "../_lib/page-access";
import type { CheckoutCapabilities } from "../deadlines/checkout-capabilities";
import type { MessageScope } from "./member-message/message-scope";

export type DashboardNavKey =
  | "dashboard"
  | "members"
  | "memberships"
  | "plans"
  | "promotions"
  | "deadlines"
  | "payments"
  | "receipts"
  | "cash-sessions"
  | "sites"
  | "staff"
  | "announcements"
  | "closures"
  | "schedule"
  | "roles"
  | "messages"
  | "gym"
  | "subscription"
  | "history"
  | "report";

export interface DashboardNavItem {
  readonly key: DashboardNavKey;
  readonly label: string;
  readonly href: string;
}

export interface DashboardNavGroup {
  readonly id: "daily" | "manage" | "administration";
  readonly label: string;
  readonly items: readonly DashboardNavItem[];
}

export interface DashboardNavigation {
  readonly groups: readonly DashboardNavGroup[];
}

export interface WorkspaceProjection {
  readonly siteScope?: string;
  readonly siteSummary?: string | null;
  readonly sessionRevision?: string | null;
  readonly organizationId: string;
  readonly organizationName: string;
  readonly organizationLogoVersion?: string;
  readonly role: StaffRole;
  readonly customRoleName?: string;
  readonly signedInEmail: string | null;
  readonly ownPhotoVersion?: string;
  readonly organizationCount?: number;
  readonly showSwitchOrganization: boolean;
  readonly announcementSummary?: WorkspaceAnnouncementSummary | null;
  readonly accessFingerprint?: string;
  readonly allowedPages?: readonly WorkspacePageKey[];
  readonly checkoutCapabilities?: CheckoutCapabilities;
  readonly messageScope?: MessageScope;
}

const ANNOUNCEMENT_EXPIRY_TOLERANCE_MS = 1_000;

export interface ReceivedAnnouncementSummary extends WorkspaceAnnouncementSummary {
  readonly receivedAt: number;
  readonly firstReceivedAt: number;
  readonly expiresAt: number | null;
}

const firstReceived = new WeakMap<WorkspaceAnnouncementSummary, number>();

export function receivedAnnouncementSummary(
  summary: WorkspaceAnnouncementSummary | null | undefined,
  now: number,
): ReceivedAnnouncementSummary | null | undefined {
  if (!summary) return summary;
  const firstReceivedAt = firstReceived.get(summary) ?? now;
  firstReceived.set(summary, firstReceivedAt);
  return { ...summary, receivedAt: now, firstReceivedAt, expiresAt: summary.refreshAfterMs ? now + summary.refreshAfterMs : null };
}

function isReceivedAnnouncementSummary(summary: WorkspaceAnnouncementSummary): summary is ReceivedAnnouncementSummary {
  return typeof (summary as Partial<ReceivedAnnouncementSummary>).receivedAt === "number";
}

export function receivedBefore(summary: WorkspaceAnnouncementSummary | null | undefined, reading: number | undefined) {
  return reading !== undefined && !!summary && isReceivedAnnouncementSummary(summary) && summary.firstReceivedAt <= reading;
}

export function announcementSchedule(summary: WorkspaceAnnouncementSummary, now: number) {
  if (isReceivedAnnouncementSummary(summary)) return { receivedAt: summary.receivedAt, expiresAt: summary.expiresAt };
  return { receivedAt: now, expiresAt: summary.refreshAfterMs ? now + summary.refreshAfterMs : null };
}

function sameImportantAnnouncement(previous: WorkspaceAnnouncement | null | undefined, next: WorkspaceAnnouncement | null | undefined) {
  if (!previous || !next) return previous === next;
  return previous.id === next.id && previous.title === next.title && previous.body === next.body
    && previous.publishedAt === next.publishedAt && previous.read === next.read;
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
    && previous.unread === next.unread
    && (previous.unreadNotifications ?? 0) === (next.unreadNotifications ?? 0)
    && JSON.stringify(previous.cashShiftReminders??[])===JSON.stringify(next.cashShiftReminders??[])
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
    && previous.siteSummary === next.siteSummary
    && previous.sessionRevision === next.sessionRevision
    && previous.organizationId === next.organizationId
    && previous.organizationName === next.organizationName
    && previous.organizationLogoVersion === next.organizationLogoVersion
    && previous.role === next.role
    && previous.customRoleName === next.customRoleName
    && previous.signedInEmail === next.signedInEmail
    && previous.ownPhotoVersion === next.ownPhotoVersion
    && previous.organizationCount === next.organizationCount
    && previous.showSwitchOrganization === next.showSwitchOrganization
    && previous.accessFingerprint === next.accessFingerprint
    && sameAllowedPages(previous.allowedPages, next.allowedPages)
    && JSON.stringify(previous.checkoutCapabilities) === JSON.stringify(next.checkoutCapabilities)
    && JSON.stringify(previous.messageScope) === JSON.stringify(next.messageScope)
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
  allowedPages,
}: {
  organizationId: string;
  role: StaffRole;
  allowedPages: readonly WorkspacePageKey[];
}): DashboardNavigation {
  const href = (path: string) =>
    `${path}?organization=${encodeURIComponent(organizationId)}`;

  const allowed = new Set<DashboardNavKey>(allowedPages ?? ["dashboard"]);
  const owner = role === "owner";
  const daily: DashboardNavItem[] = [
    { key: "dashboard" as const, label: "Tableau de bord", href: dashboardHref(organizationId) },
    { key: "members" as const, label: "Membres", href: href("/dashboard/members") },
    { key: "deadlines" as const, label: "Échéances", href: href("/dashboard/deadlines") },
    ...(owner ? [{ key: "payments" as const, label: "Caisse", href: href("/dashboard/payments") }] : []),
    { key: "receipts" as const, label: "Reçus", href: href("/dashboard/receipts") },
    { key: "cash-sessions" as const, label: "Ma caisse", href: href("/dashboard/cash-sessions") },
  ].filter((item) => item.key === "dashboard" || allowed.has(item.key));
  const manage: DashboardNavItem[] = [
    { key: "memberships" as const, label: "Abonnements", href: href("/dashboard/memberships") },
    { key: "plans" as const, label: "Formules", href: href("/dashboard/plans") },
    { key: "promotions" as const, label: "Promotions", href: href("/dashboard/promotions") },
    ...(owner ? [{ key: "schedule" as const, label: "Planning", href: href("/dashboard/schedule") }] : []),
    { key: "closures" as const, label: "Fermetures", href: href("/dashboard/closures") },
  ].filter((item) => allowed.has(item.key));
  const administration: DashboardNavItem[] = owner
    ? [
        { key: "staff" as const, label: "Équipe", href: href("/dashboard/staff") },
        { key: "roles" as const, label: "Rôles", href: href("/dashboard/roles") },
        { key: "sites" as const, label: "Sites", href: href("/dashboard/sites") },
        { key: "announcements" as const, label: "Annonces", href: href("/dashboard/announcements") },
        { key: "messages" as const, label: "Messages WhatsApp", href: href("/dashboard/messages") },
        { key: "report" as const, label: "Rapport mensuel", href: href("/dashboard/report") },
        { key: "gym" as const, label: "Ma salle", href: href("/dashboard/gym") },
        { key: "subscription" as const, label: "Mon abonnement", href: href("/dashboard/subscription") },
        { key: "history" as const, label: "Historique", href: href("/dashboard/history") },
      ].filter((item) => allowed.has(item.key))
    : [];

  return {
    groups: [
      { id: "daily" as const, label: "Au quotidien", items: daily },
      { id: "manage" as const, label: "Gestion", items: manage },
      { id: "administration" as const, label: "Administration", items: administration },
    ].filter((group) => group.items.length > 0),
  };
}

export function activeKeyFor(pathname: string): DashboardNavKey {
  if (pathname === "/dashboard") return "dashboard";
  if (pathname.startsWith("/dashboard/memberships")) return "memberships";
  if (pathname.startsWith("/dashboard/members")) return "members";
  if (pathname.startsWith("/dashboard/plans")) return "plans";
  if (pathname.startsWith("/dashboard/promotions")) return "promotions";
  if (pathname.startsWith("/dashboard/deadlines")) return "deadlines";
  if (pathname.startsWith("/dashboard/receipts")) return "receipts";
  if (pathname.startsWith("/dashboard/cash-sessions")) return "cash-sessions";
  if (pathname.startsWith("/dashboard/payments")) return "payments";
  if (pathname.startsWith("/dashboard/sites")) return "sites";
  if (pathname.startsWith("/dashboard/staff")) return "staff";
  if (pathname.startsWith("/dashboard/announcements")) return "announcements";
  if (pathname.startsWith("/dashboard/schedule")) return "schedule";
  if (pathname.startsWith("/dashboard/closures")) return "closures";
  if (pathname.startsWith("/dashboard/roles")) return "roles";
  if (pathname.startsWith("/dashboard/messages")) return "messages";
  if (pathname.startsWith("/dashboard/gym") || pathname.startsWith("/dashboard/fees")) return "gym";
  if (pathname.startsWith("/dashboard/subscription")) return "subscription";
  if (pathname.startsWith("/dashboard/history")) return "history";
  if (pathname.startsWith("/dashboard/report")) return "report";
  return "dashboard";
}

export function quickNavigation({ groups }: DashboardNavigation): readonly DashboardNavItem[] {
  const items = groups
    .filter((group) => group.id !== "administration")
    .flatMap((group) => group.items)
    .slice(0, 4);
  return items.length > 1 ? items : [];
}
