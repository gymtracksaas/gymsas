"use client";

import { type ReactNode, useSyncExternalStore } from "react";

import { cn } from "@/lib/utils";
import type { DashboardNavKey, DashboardNavigation } from "./dashboard-navigation";
import { AnnouncementBanner, NotificationBell, useNotifications } from "./notification-bell";
import type { WorkspaceProjection } from "./dashboard-navigation-model";
import { MobileNavSheet } from "./mobile-nav-sheet";
import { SidebarPanel } from "./sidebar-panel";
import { WorkspaceHeader } from "./workspace-header";
import type { WorkspaceHeaderMeta, WorkspaceHeaderState } from "./workspace-header-model";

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
  headerMeta,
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
  headerMeta: WorkspaceHeaderMeta | null;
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

  return (
    <MobileNavSheet
      activeKey={activeKey}
      navigation={navigation}
      neutral={neutral}
      organizationName={organizationName}
      roleLabel={roleLabel}
    >
      <aside
        aria-label="Menu latéral"
        className={cn(
          "hidden shrink-0 flex-col border-r border-border bg-card/40 lg:sticky lg:top-0 lg:flex lg:h-screen",
          collapsed ? "w-[76px] p-3" : "w-[248px] p-4",
        )}
      >
        <SidebarPanel
          activeKey={activeKey}
          collapsed={collapsed}
          navigation={navigation}
          neutral={neutral}
          onToggleCollapse={toggleSidebar}
          organizationName={organizationName}
          roleLabel={roleLabel}
        />
      </aside>
      <div className="min-w-0 flex-1">
        <WorkspaceHeader
          bell={bell}
          headerMeta={headerMeta}
          organizationCount={organizationCount}
          organizationName={organizationName}
          roleLabel={roleLabel}
          showMobileMenu={headerState !== "cleared"}
          showSwitchOrganization={showSwitchOrganization}
          signedInEmail={signedInEmail}
          ownPhotoVersion={ownPhotoVersion}
          state={headerState}
        />
        {home && feed.important && <AnnouncementBanner key={feed.important.id} item={feed.important} ownerSeesReadings={feed.ownerSeesReadings} markRead={feed.markRead} />}
        {children}
      </div>
    </MobileNavSheet>
  );
}
