import {
  Banknote,
  Building2,
  CalendarClock,
  CreditCard,
  IdCard,
  LayoutDashboard,
  ShieldCheck,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

import type { DashboardNavKey } from "./dashboard-navigation-model";

export {
  dashboardHref,
  dashboardNavigation,
} from "./dashboard-navigation-model";
export type {
  DashboardNavGroup,
  DashboardNavItem,
  DashboardNavKey,
  DashboardNavigation,
} from "./dashboard-navigation-model";

const NAV_ICONS: Record<DashboardNavKey, LucideIcon> = {
  dashboard: LayoutDashboard,
  members: Users,
  memberships: IdCard,
  plans: CreditCard,
  deadlines: CalendarClock,
  payments: Banknote,
  sites: Building2,
  staff: UserRound,
  roles: ShieldCheck,
  "switch-organization": Building2,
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
