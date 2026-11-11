import {
  Building2,
  CreditCard,
  IdCard,
  LayoutDashboard,
  ShieldCheck,
  SlidersHorizontal,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

import type { StaffRole } from "@/lib/api/me-context";
import { cn } from "@/lib/utils";

/**
 * Route-private navigation for the dashboard landing screen.
 *
 * One list feeds both the sidebar and the quick-access strip, so the two can
 * never disagree about which destinations this staff member may see. The
 * visibility rules mirror the previous dashboard exactly: Members, Memberships
 * and Plans are shown to every role, Staff and Roles only to an Owner. The API
 * remains the real authorization boundary; hiding a link is convenience.
 */

export type DashboardNavKey =
  | "dashboard"
  | "members"
  | "memberships"
  | "plans"
  | "staff"
  | "roles"
  | "switch-organization"
  | "admin";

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
  /** The five (or three) destinations shown as tiles above the content grid. */
  readonly shortcuts: readonly DashboardNavItem[];
  /** Account-level destinations; rendered with the session controls. */
  readonly utilities: readonly DashboardNavItem[];
}

const NAV_ICONS: Record<DashboardNavKey, LucideIcon> = {
  dashboard: LayoutDashboard,
  members: Users,
  memberships: IdCard,
  plans: CreditCard,
  staff: UserRound,
  roles: ShieldCheck,
  "switch-organization": Building2,
  admin: SlidersHorizontal,
};

export function DashboardNavIcon({
  className,
  navKey,
}: {
  className?: string;
  navKey: DashboardNavKey;
}) {
  const Icon = NAV_ICONS[navKey];
  return <Icon aria-hidden="true" className={cn("size-[19px]", className)} />;
}

/** The dashboard always carries the verified selected organization explicitly. */
export function dashboardHref(organizationId: string): string {
  return `/dashboard?organization=${encodeURIComponent(organizationId)}`;
}

/**
 * Builds the filtered navigation. `role` is the role returned by
 * `/v1/me/context` for the selected organization, never a URL value.
 */
export function dashboardNavigation({
  organizationId,
  role,
  organizationCount,
  platformAdmin,
}: {
  organizationId: string;
  role: StaffRole;
  organizationCount: number;
  platformAdmin: boolean;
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
  ];

  // Owner-only staff and custom-role management (GYM-85, GYM-82). The API
  // rejects every non-Owner, so this is presentation only.
  const organization: DashboardNavItem[] =
    role === "owner"
      ? [
          { key: "staff", label: "Staff", href: href("/dashboard/staff") },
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
  if (platformAdmin) {
    utilities.push({ key: "admin", label: "Platform administration", href: "/admin" });
  }

  return {
    groups: [
      { id: "workspace", label: "Workspace", items: workspace },
      { id: "manage", label: "Manage", items: manage },
      ...(organization.length
        ? [{ id: "organization" as const, label: "Organization", items: organization }]
        : []),
    ],
    shortcuts: [...manage, ...organization],
    utilities,
  };
}
