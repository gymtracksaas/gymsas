import {
  BadgeCheck,
  Banknote,
  Building2,
  ChartColumn,
  CalendarClock,
  CalendarX,
  CalendarDays,
  CreditCard,
  History,
  IdCard,
  LayoutDashboard,
  Megaphone,
  MessageCircle,
  ReceiptText,
  ShieldCheck,
  Store,
  Tag,
  UserRound,
  Users,
  type LucideIcon,
} from "lucide-react";

import { cn } from "@/lib/utils";

import type { DashboardNavKey } from "./dashboard-navigation-model";

export { dashboardNavigation } from "./dashboard-navigation-model";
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
  promotions: Tag,
  deadlines: CalendarClock,
  payments: Banknote,
  receipts: ReceiptText,
  "cash-sessions": Banknote,
  sites: Building2,
  staff: UserRound,
  announcements: Megaphone,
  closures: CalendarX,
  schedule: CalendarDays,
  roles: ShieldCheck,
  messages: MessageCircle,
  gym: Store,
  subscription: BadgeCheck,
  history: History,
  report: ChartColumn,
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
