import "./browser-process-shim";
import { createRoot } from "react-dom/client";
import { AppRouterContext, type AppRouterInstance } from "next/dist/shared/lib/app-router-context.shared-runtime";

import { DiscardChangesDialog, UnsavedChangesProvider, UnsavedEntry, useUnsavedChanges } from "@/components/unsaved-changes";
import { dashboardNavigation } from "@/app/dashboard/_components/dashboard-navigation-model";
import { MobileNavSheet } from "@/app/dashboard/_components/mobile-nav-sheet";
import { WorkspaceHeader } from "@/app/dashboard/_components/workspace-header";

const events: string[] = [];
Object.assign(window, { workspaceEvents: events });

const params = new URLSearchParams(window.location.search);
const navigation = dashboardNavigation({ organizationId: "00000000-0000-4000-8000-000000000001", role: "owner" });
const router = {
  push: (href: string) => events.push(`push ${href}`),
  replace: (href: string) => events.push(`replace ${href}`),
  refresh: () => events.push("refresh"),
  prefetch: () => {},
  back: () => {},
  forward: () => {},
} as unknown as AppRouterInstance;

document.addEventListener("submit", (event) => {
  const form = event.target as HTMLFormElement;
  events.push(`${form.method} ${form.getAttribute("action")}`);
  event.preventDefault();
});

function Frame() {
  const guard = useUnsavedChanges({ beforeUnload: true });
  const state = (params.get("state") ?? "verified") as "verified" | "cleared";
  return (
    <AppRouterContext.Provider value={router}>
      <UnsavedChangesProvider guard={guard}>
        <MobileNavSheet
          activeKey="members"
          navigation={navigation}
          neutral={state !== "verified"}
          organizationName="Atlas Gym"
          roleLabel="Owner"
        >
          <WorkspaceHeader
            headerMeta={{ pathname: "/", trail: [{ label: "Members", href: "/dashboard/members" }, { label: "Register" }], siteLabel: { kind: "single", name: "Casablanca Anfa Centre", timezone: "Africa/Casablanca" } }}
            organizationCount={2}
            organizationName="Atlas Gym"
            roleLabel="Owner"
            showMobileMenu={state === "verified"}
            showSwitchOrganization={params.get("gyms") !== "1"}
            signedInEmail="owner@atlas.test"
            state={state}
          />
          <UnsavedEntry><label>First name <input name="firstName" /></label></UnsavedEntry>
        </MobileNavSheet>
        <DiscardChangesDialog guard={guard} />
      </UnsavedChangesProvider>
    </AppRouterContext.Provider>
  );
}

const root = document.getElementById("root");
if (root) createRoot(root).render(<Frame />);
