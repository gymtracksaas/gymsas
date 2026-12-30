import "./browser-process-shim";
import { useState } from "react";
import { createRoot } from "react-dom/client";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

import { DiscardChangesDialog, UnsavedChangesProvider, UnsavedEntry, useUnsavedChanges } from "@/components/unsaved-changes";
import { dashboardNavigation } from "@/app/dashboard/_components/dashboard-navigation-model";
import { MobileNavSheet } from "@/app/dashboard/_components/mobile-nav-sheet";
import { SidebarPanel } from "@/app/dashboard/_components/sidebar-panel";
import { WorkspaceHeader } from "@/app/dashboard/_components/workspace-header";
import { WORKSPACE_PAGE_KEYS } from "@/app/dashboard/_lib/page-access";
import type { MemberSearchWorkspace } from "@/app/dashboard/_components/member-search/member-search-results";

const events: string[] = [];
Object.assign(window, { workspaceEvents: events });

const params = new URLSearchParams(window.location.search);
const ORGANIZATION = "00000000-0000-4000-8000-000000000001";
const memberSearch: MemberSearchWorkspace = {
  checkout: {
    organizationId: ORGANIZATION,
    canCollect: false,
    canChangePrice: false,
    canViewReceipts: false,
    canRenew: false,
    canRenewWithCollect: false,
    canSettle: false,
    canSettleWithCollect: false,
    canReverse: false,
    canCancelUnpaid: false,
    canCorrectImport: false,
    cashPinRequired: false,
    hasCashPin: false,
    siteTimeZones: {},
  },
  messages: { organizationId: ORGANIZATION, organizationName: "Atlas Gym", editableSiteIds: [] },
};
const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role: "owner", allowedPages: WORKSPACE_PAGE_KEYS });
const router = {
  push: (href: string) => events.push(`push ${href}`),
  replace: (href: string) => events.push(`replace ${href}`),
  refresh: () => events.push("refresh"),
  prefetch: () => {},
  back: () => {},
  forward: () => {},
} as unknown as AppRouterInstance;

document.addEventListener("submit", (event) => {
  if (event.defaultPrevented) return;
  const form = event.target as HTMLFormElement;
  events.push(`${form.method} ${form.getAttribute("action")}`);
  event.preventDefault();
});

function Frame() {
  const guard = useUnsavedChanges({ beforeUnload: true });
  const [collapsed, setCollapsed] = useState(params.get("sidebar") === "collapsed");
  const state = (params.get("state") ?? "verified") as "verified" | "cleared";
  return (
    <AppRouterContext.Provider value={router}>
      <UnsavedChangesProvider guard={guard}>
        <MobileNavSheet
          activeKey="members"
          navigation={navigation}
          neutral={state !== "verified"}
          organizationName="Atlas Gym"
          roleLabel="Propriétaire"
          siteSummary="2 sites"
        >
          <aside aria-label="Menu latéral" style={{ width: collapsed ? 76 : 248, height: 720, overflow: "hidden" }}>
            <SidebarPanel
              activeKey="members"
              collapsed={collapsed}
              navigation={navigation}
              neutral={state !== "verified"}
              organizationName="Atlas Gym"
              roleLabel="Propriétaire"
              siteSummary="2 sites"
            />
          </aside>
          <WorkspaceHeader
            memberSearch={state === "verified" ? memberSearch : null}
            onToggleSidebar={() => setCollapsed((value) => !value)}
            sidebarCollapsed={collapsed}
            organizationCount={2}
            organizationName="Atlas Gym"
            roleLabel="Propriétaire"
            showMobileMenu={state === "verified"}
            showSwitchOrganization={params.get("gyms") !== "1"}
            signedInEmail="owner@atlas.test"
            state={state}
          />
          <UnsavedEntry><label>Prénom <input name="firstName" /></label></UnsavedEntry>
        </MobileNavSheet>
        <DiscardChangesDialog guard={guard} />
      </UnsavedChangesProvider>
    </AppRouterContext.Provider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Frame />);
