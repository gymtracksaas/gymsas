"use client";

import {
  createContext,
  memo,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
  useState,
  type ReactNode,
} from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";

import { currentSessionRevision, observeSessionRevision } from "@/lib/auth/session-revision";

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

const STALE_ATTRIBUTE = "data-gymtrack-session-stale";

function subscribeToSessionRevision(onChange: () => void) {
  return observeSessionRevision(onChange);
}

function unverifiedServerRevision(): undefined {
  return undefined;
}

function SessionStaleGate({
  renderedRevision,
  registered,
  contentGeneration,
  children,
}: {
  renderedRevision: string | null;
  registered: boolean;
  contentGeneration: number;
  children: ReactNode;
}) {
  const router = useRouter();
  const cookieRevision = useSyncExternalStore(
    subscribeToSessionRevision,
    currentSessionRevision,
    () => renderedRevision,
  );
  const stale = registered && cookieRevision !== renderedRevision;
  const requested = useRef<string | null | undefined>(undefined);
  const retriedOnline = useRef<string | null | undefined>(undefined);

  useEffect(() => {
    if (!stale) {
      requested.current = undefined;
      retriedOnline.current = undefined;
      return;
    }
    if (requested.current === cookieRevision) return;
    requested.current = cookieRevision;
    router.refresh();
  }, [stale, cookieRevision, router]);

  useEffect(() => {
    if (!stale) return;
    function onOnline() {
      if (currentSessionRevision() !== cookieRevision || retriedOnline.current === cookieRevision) return;
      retriedOnline.current = cookieRevision;
      router.refresh();
    }
    window.addEventListener("online", onOnline);
    return () => window.removeEventListener("online", onOnline);
  }, [stale, cookieRevision, router]);

  useEffect(() => {
    let leftPage = false;
    function markLeft() {
      leftPage = true;
    }
    function revalidateReturnedTab() {
      if (!leftPage || document.visibilityState === "hidden") return;
      leftPage = false;
      router.refresh();
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") markLeft();
      else revalidateReturnedTab();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) revalidateReturnedTab();
    }
    window.addEventListener("blur", markLeft);
    window.addEventListener("focus", revalidateReturnedTab);
    window.addEventListener("pageshow", onPageShow);
    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      window.removeEventListener("blur", markLeft);
      window.removeEventListener("focus", revalidateReturnedTab);
      window.removeEventListener("pageshow", onPageShow);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [router]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    function hideProtectedContent() {
      root.setAttribute(STALE_ATTRIBUTE, "true");
    }
    function syncProtection() {
      if (registered && currentSessionRevision() !== renderedRevision) hideProtectedContent();
      else root.removeAttribute(STALE_ATTRIBUTE);
    }
    syncProtection();
    if (registered) {
      window.addEventListener("pagehide", hideProtectedContent);
      window.addEventListener("pageshow", syncProtection);
    }
    return () => {
      window.removeEventListener("pagehide", hideProtectedContent);
      window.removeEventListener("pageshow", syncProtection);
      root.removeAttribute(STALE_ATTRIBUTE);
    };
  }, [registered, renderedRevision, stale]);

  return (
    <>
      {stale ? (
        <p className="p-6 text-sm text-muted-foreground" role="status">
          Session modifiée. Vérification de la session…
        </p>
      ) : null}
      <div
        key={contentGeneration}
        data-gymtrack-protected-content
        style={stale ? { display: "none" } : undefined}
      >
        {children}
      </div>
    </>
  );
}

export function DashboardShellProvider({ children }: { children: ReactNode }) {
  const [projection, setProjection] = useState<WorkspaceProjection | null>(null);
  const currentToken = useRef<symbol | null>(null);
  const [renderedRevision, setRenderedRevision] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const [contentGeneration, setContentGeneration] = useState(0);
  const lastRenderedRevision = useRef<string | null | undefined>(undefined);

  const register = useCallback((next: WorkspaceProjection, token: symbol) => {
    currentToken.current = token;
    const revision = next.sessionRevision ?? null;
    if (lastRenderedRevision.current !== undefined && lastRenderedRevision.current !== revision) {
      setContentGeneration(value => value + 1);
    }
    lastRenderedRevision.current = revision;
    setRenderedRevision(revision);
    setRegistered(true);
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
        <SessionStaleGate renderedRevision={renderedRevision} registered={registered} contentGeneration={contentGeneration}>
          <div className="lg:flex">
            <WorkspaceFrameScope projection={projection} />
            <div className="min-w-0 flex-1">{children}</div>
          </div>
        </SessionStaleGate>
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
  const browserRevision = useSyncExternalStore(
    subscribeToSessionRevision,
    currentSessionRevision,
    unverifiedServerRevision,
  );
  const verified = browserRevision !== undefined && browserRevision === sessionRevision;

  useLayoutEffect(() => {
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

  return (
    <div data-gymtrack-protected-content hidden={!verified} style={{ display: verified ? "contents" : "none" }}>
      {verified ? <TelemetryScreen context={`${organizationId}:${signedInEmail ?? ""}`} sessionRevision={sessionRevision} /> : null}
      {browserRevision === undefined || verified ? children : null}
    </div>
  );
}

/** Clears a projection for a verified failure view with no success bridge. */
export function WorkspaceScopeClear() {
  const registration = useContext(WorkspaceContext);
  useEffect(() => {
    registration?.clear();
  }, [registration]);
  return null;
}
