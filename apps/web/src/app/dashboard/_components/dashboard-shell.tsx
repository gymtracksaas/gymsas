"use client";

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";

import { staffRoleLabel } from "@/lib/ui/presentation";
import { DashboardFrame } from "./dashboard-frame";
import {
  matchesWorkspaceSelection,
  sameWorkspaceProjection,
  type WorkspaceProjection,
} from "./dashboard-navigation-model";
import { TelemetryScreen } from "@/app/_components/telemetry-screen";
import {
  dashboardNavigation,
  type DashboardNavKey,
  type DashboardNavigation,
} from "./dashboard-navigation";

/**
 * Persistent staff workspace shell.
 *
 * The real sidebar lives here, above the route content, so a route-level
 * `loading.tsx` can replace only the right-hand page while the same aside node
 * stays mounted. Access control is never decided here: the layout receives a
 * minimal projection registered by the successful page from its own verified
 * server response. A layout cannot read `searchParams`, and layouts are not
 * re-rendered on client navigation, so the URL is used only to reject a
 * projection that no longer matches the committed selection.
 */

interface WorkspaceRegistration {
  register: (projection: WorkspaceProjection, token: symbol) => void;
  unregister: (token: symbol) => void;
  clear: () => void;
}

const WorkspaceContext = createContext<WorkspaceRegistration | null>(null);

const EMPTY_NAVIGATION: DashboardNavigation = { groups: [], utilities: [] };

export function DashboardShellProvider({ children }: { children: ReactNode }) {
  const [projection, setProjection] = useState<WorkspaceProjection | null>(null);
  const currentToken = useRef<symbol | null>(null);

  const register = useCallback((next: WorkspaceProjection, token: symbol) => {
    currentToken.current = token;
    setProjection(previous => sameWorkspaceProjection(previous, next) ? previous : next);
  }, []);

  const unregister = useCallback((token: symbol) => {
    // Keep the last verified projection while a route fallback replaces the
    // page: the same-tenant sidebar must survive the loading boundary. A new
    // page registers its own projection, an organization mismatch fails
    // closed, and failure views clear explicitly via WorkspaceScopeClear.
    if (currentToken.current === token) currentToken.current = null;
  }, []);

  const clear = useCallback(() => {
    currentToken.current = null;
    setProjection(null);
  }, []);

  const contextValue = useMemo(
    () => ({ register, unregister, clear }),
    [register, unregister, clear],
  );

  return (
    <WorkspaceContext.Provider value={contextValue}>
      <div className="min-h-screen bg-background text-foreground">
        <div className="lg:flex">
          <WorkspaceFrameScope projection={projection} />
          <div className="min-w-0 flex-1">{children}</div>
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

function WorkspaceFrameScope({ projection }: { projection: WorkspaceProjection | null }) {
  const searchParams = useSearchParams();
  const verified = projection !== null && matchesWorkspaceSelection(projection, searchParams);
  return <WorkspaceFrame projection={verified ? projection : null} />;
}

const WorkspaceFrame = memo(function WorkspaceFrame({ projection }: { projection: WorkspaceProjection | null }) {
  const activeKey = activeKeyFor(usePathname());
  const navigation = useMemo(() => projection
    ? withOrganizationSwitch(
        dashboardNavigation({
          organizationId: projection.organizationId,
          role: projection.role,
          organizationCount: projection.organizationCount ?? 1,
        }),
        projection,
      )
    : EMPTY_NAVIGATION, [projection]);

  return (
    <DashboardFrame
      notifications={projection && (projection.role === "owner" || projection.role === "manager") ? projection : null}
      activeKey={activeKey}
      navigation={navigation}
      neutral={projection === null}
      organizationName={projection?.organizationName ?? ""}
      roleLabel={projection ? staffRoleLabel(projection.role, projection.customRoleName) : ""}
      signedInEmail={projection?.signedInEmail ?? null}
    />
  );
});

function withOrganizationSwitch(
  navigation: DashboardNavigation,
  projection: WorkspaceProjection,
): DashboardNavigation {
  if (!projection.showSwitchOrganization) return navigation;
  return {
    ...navigation,
    utilities: [
      {
        key: "switch-organization",
        label:
          projection.organizationCount && projection.organizationCount > 1
            ? `Switch organization (${projection.organizationCount})`
            : "Switch organization",
        href: "/select-organization",
      },
    ],
  };
}

function activeKeyFor(pathname: string): DashboardNavKey {
  if (pathname === "/dashboard") return "dashboard";
  if (pathname.startsWith("/dashboard/memberships")) return "memberships";
  if (pathname.startsWith("/dashboard/members")) return "members";
  if (pathname.startsWith("/dashboard/plans")) return "plans";
  if (pathname.startsWith("/dashboard/deadlines")) return "deadlines";
  if (pathname.startsWith("/dashboard/payments")) return "payments";
  if (pathname.startsWith("/dashboard/sites")) return "sites";
  if (pathname.startsWith("/dashboard/staff")) return "staff";
  if (pathname.startsWith("/dashboard/announcements")) return "announcements";
  if (pathname.startsWith("/dashboard/roles")) return "roles";
  return "dashboard";
}

/**
 * Registers the page's already-verified, serializable sidebar projection with
 * the persistent shell. Cleanup is token-guarded so an older page cannot clear
 * a newer page's context during an interrupted or superseded navigation.
 */
export function WorkspaceScope({
  children,
  customRoleName,
  organizationCount,
  organizationId,
  organizationName,
  role,
  showSwitchOrganization,
  signedInEmail,
  sessionRevision,
}: WorkspaceProjection & { children: ReactNode; sessionRevision: string | null }) {
  const registration = useContext(WorkspaceContext);

  useEffect(() => {
    if (!registration) return;
    const token = Symbol("workspace-scope");
    registration.register(
      {
        organizationId,
        organizationName,
        role,
        customRoleName,
        sessionRevision,
        signedInEmail,
        organizationCount,
        showSwitchOrganization,
      },
      token,
    );
    return () => registration.unregister(token);
  }, [
    registration,
    sessionRevision,
    organizationId,
    organizationName,
    role,
    customRoleName,
    signedInEmail,
    organizationCount,
    showSwitchOrganization,
  ]);

  return <><TelemetryScreen context={`${organizationId}:${signedInEmail ?? ""}`} sessionRevision={sessionRevision} />{children}</>;
}

/** Clears a projection for a verified failure view with no success bridge. */
export function WorkspaceScopeClear() {
  const registration = useContext(WorkspaceContext);
  useEffect(() => {
    registration?.clear();
  }, [registration]);
  return null;
}
