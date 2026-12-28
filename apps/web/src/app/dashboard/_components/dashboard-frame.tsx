"use client";

import { type ReactNode, useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";
import type { DashboardNavKey, DashboardNavigation } from "./dashboard-navigation";
import { AnnouncementBanner, NotificationBell, useNotifications } from "./notification-bell";
import { quickNavigation, type WorkspaceProjection } from "./dashboard-navigation-model";
import { MobileNavSheet } from "./mobile-nav-sheet";
import { PhoneNavigation, SidebarPanel } from "./sidebar-panel";
import { WorkspaceHeader } from "./workspace-header";
import type { WorkspaceHeaderState } from "./workspace-header-model";
import type { CheckoutCapabilities } from "../deadlines/checkout-capabilities";
import type { MessageScope } from "./member-message/message-scope";

const SIDEBAR_STORAGE_KEY = "gymtrack-sidebar-collapsed";
const SIDEBAR_CHANGE_EVENT = "gymtrack-sidebar-change";
let sessionPreference: boolean | undefined;

function subscribeSidebar(onChange: () => void) {
  function onStorage(event: StorageEvent) {
    if (event.key === SIDEBAR_STORAGE_KEY || event.key === null) onChange();
  }

  window.addEventListener("storage", onStorage);
  window.addEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  return () => {
    window.removeEventListener("storage", onStorage);
    window.removeEventListener(SIDEBAR_CHANGE_EVENT, onChange);
  };
}

function sidebarCollapsed() {
  if (sessionPreference !== undefined) return sessionPreference;
  try {
    return localStorage.getItem(SIDEBAR_STORAGE_KEY) === "true";
  } catch {
    return false;
  }
}

function toggleSidebar() {
  const collapsed = !sidebarCollapsed();
  try {
    localStorage.setItem(SIDEBAR_STORAGE_KEY, String(collapsed));
    sessionPreference = undefined;
  } catch {
    sessionPreference = collapsed;
  }
  window.dispatchEvent(new Event(SIDEBAR_CHANGE_EVENT));
}

export function DashboardFrame({
  children,
  home,
  notifications = null,
  activeKey = "dashboard",
  navigation,
  headerState,
  checkoutCapabilities,
  messageScope,
  siteSummary,
  organizationId,
  organizationLogoVersion,
  organizationName,
  roleLabel,
  signedInEmail,
  ownPhotoVersion,
  showSwitchOrganization,
  organizationCount,
}: {
  children: ReactNode;
  home: boolean;
  notifications?: WorkspaceProjection | null;
  activeKey?: DashboardNavKey;
  navigation: DashboardNavigation;
  headerState: WorkspaceHeaderState;
  checkoutCapabilities?: CheckoutCapabilities;
  messageScope?: MessageScope;
  siteSummary: string | null;
  organizationId?: string;
  organizationLogoVersion?: string;
  organizationName: string;
  roleLabel: string;
  signedInEmail: string | null;
  ownPhotoVersion?: string;
  showSwitchOrganization: boolean;
  organizationCount?: number;
}) {
  const feed = useNotifications(notifications);
  const bell = notifications && feed.active ? <NotificationBell key={feed.context} {...feed} /> : null;
  const collapsed = useSyncExternalStore(subscribeSidebar, sidebarCollapsed, () => false);
  const neutral = headerState !== "verified";
  const quickItems = neutral ? [] : quickNavigation(navigation);
  const canSearchMembers = navigation.groups.some((group) => group.items.some((item) => item.key === "members"));

  return (
    <MobileNavSheet
      activeKey={activeKey}
      navigation={navigation}
      neutral={neutral}
      organizationId={organizationId}
      organizationLogoVersion={organizationLogoVersion}
      organizationName={organizationName}
      roleLabel={roleLabel}
      siteSummary={siteSummary}
    >
      <aside
        aria-label="Menu latéral"
        className={cn(
          "hidden shrink-0 flex-col bg-sidebar lg:sticky lg:top-0 lg:flex lg:h-screen",
          collapsed ? "w-[76px] px-3 pb-4" : "w-[248px] px-4 pb-4",
        )}
      >
        <SidebarPanel
          activeKey={activeKey}
          collapsed={collapsed}
          navigation={navigation}
          neutral={neutral}
          organizationId={organizationId}
          organizationLogoVersion={organizationLogoVersion}
          organizationName={organizationName}
          roleLabel={roleLabel}
          siteSummary={siteSummary}
        />
      </aside>
      <div className={cn("min-w-0 flex-1 bg-sidebar lg:pr-2", quickItems.length > 0 && "max-lg:pb-20")}>
        <WorkspaceHeader
          bell={bell}
          memberSearch={canSearchMembers && checkoutCapabilities && messageScope ? { checkout: checkoutCapabilities, messages: messageScope } : null}
          onToggleSidebar={toggleSidebar}
          sidebarCollapsed={collapsed}
          organizationCount={organizationCount}
          organizationName={organizationName}
          roleLabel={roleLabel}
          showMobileMenu={headerState !== "cleared"}
          showSwitchOrganization={showSwitchOrganization}
          signedInEmail={signedInEmail}
          ownPhotoVersion={ownPhotoVersion}
          state={headerState}
        />
        <div data-workspace-sheet className="min-h-[calc(100dvh-3.5rem)] bg-background lg:min-h-[calc(100dvh-4rem)]">
        {home && feed.important && <AnnouncementBanner key={feed.important.id} item={feed.important} ownerSeesReadings={feed.ownerSeesReadings} markRead={feed.markRead} />}
        {children}
        </div>
        {quickItems.length > 0 ? <PhoneNavigation activeKey={activeKey} items={quickItems} /> : null}
      </div>
    </MobileNavSheet>
  );
}
