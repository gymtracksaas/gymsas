"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useSearchParams } from "next/navigation";

import type { StaffRole } from "@/lib/api/me-context";
import { staffRoleLabel } from "@/lib/ui/presentation";
import { DashboardFrame } from "./dashboard-frame";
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

export interface WorkspaceProjection {
  readonly organizationId: string;
  readonly organizationName: string;
  readonly role: StaffRole;
  readonly customRoleName?: string;
  readonly signedInEmail: string | null;
  readonly organizationCount?: number;
  readonly showSwitchOrganization: boolean;
}

interface WorkspaceRegistration {
  register: (projection: WorkspaceProjection, token: symbol) => void;
  unregister: (token: symbol) => void;
  clear: () => void;
}

const WorkspaceContext = createContext<WorkspaceRegistration | null>(null);

const EMPTY_NAVIGATION: DashboardNavigation = { groups: [], utilities: [] };

export function DashboardShellProvider({ children }: { children: ReactNode }) {
  const pathname = usePathname();
  const searchParams = useSearchParams();
  const [projection, setProjection] = useState<WorkspaceProjection | null>(null);
  const currentToken = useRef<symbol | null>(null);

  const register = useCallback((next: WorkspaceProjection, token: symbol) => {
    currentToken.current = token;
    setProjection(next);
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

  const selectedOrganization = searchParams.get("organization")?.toLowerCase() ?? null;
  // Fail closed: a projection from a previous organization is never displayed
  // under a different organization URL. The only no-query case that is safe is
  // a single-organization account, which the application selects implicitly.
  const verified =
    projection !== null &&
    (selectedOrganization === null
      ? projection.organizationCount === 1
      : projection.organizationId.toLowerCase() === selectedOrganization);
  const activeKey = activeKeyFor(pathname);

  const navigation: DashboardNavigation = verified
    ? withOrganizationSwitch(
        dashboardNavigation({
          organizationId: projection.organizationId,
          role: projection.role,
          organizationCount: projection.organizationCount ?? 1,
        }),
        projection,
      )
    : EMPTY_NAVIGATION;

  return (
    <WorkspaceContext.Provider value={contextValue}>
      <div className="min-h-screen bg-background text-foreground">
        <div className="lg:flex">
          <DashboardFrame
            activeKey={activeKey}
            navigation={navigation}
            neutral={!verified}
            organizationName={projection?.organizationName ?? ""}
            roleLabel={
              projection
                ? staffRoleLabel(projection.role, projection.customRoleName)
                : ""
            }
            signedInEmail={projection?.signedInEmail ?? null}
          />
          <div className="min-w-0 flex-1">{children}</div>
        </div>
      </div>
    </WorkspaceContext.Provider>
  );
}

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
        signedInEmail,
        organizationCount,
        showSwitchOrganization,
      },
      token,
    );
    return () => registration.unregister(token);
  }, [
    registration,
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
