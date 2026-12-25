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

import { closeAnnouncementRealtime } from "@/lib/announcements/realtime";
import { currentSessionRevision, observeSessionRevision, STALE_ATTRIBUTE } from "@/lib/auth/session-revision";
import { accessCheckOutcome, decideResume, WORKSPACE_RESUMED_EVENT, type AccessCheckResult } from "@/lib/auth/workspace-resume";
import { captureViewPosition } from "@/lib/ui/view-position";
import { checkWorkspaceAccess } from "./check-workspace-access";
import { SessionCheckScreen } from "./session-check-screen";
import { ViewDataProvider } from "@/lib/view-data/view-data-context";
import { claimDashboardHistoryRefresh, resetDashboardDataChanges } from "@/lib/view-data/route-freshness";
import { createViewDataStore, type ViewDataScope } from "@/lib/view-data/view-data-store";

import { staffRoleLabel } from "@/lib/ui/presentation";
import { DiscardChangesDialog, UnsavedChangesProvider, useUnsavedChanges } from "@/components/unsaved-changes";
import { DashboardFrame } from "./dashboard-frame";
import {
  matchesWorkspaceSelection,
  receivedAnnouncementSummary,
  sameWorkspaceProjection,
  type WorkspaceProjection,
} from "./dashboard-navigation-model";
import { TelemetryScreen } from "@/app/_components/telemetry-screen";
import {
  dashboardNavigation,
  type DashboardNavKey,
  type DashboardNavigation,
} from "./dashboard-navigation";
import {
  headerMetaForPath,
  sameWorkspaceHeaderMeta,
  type WorkspaceBreadcrumbItem,
  type WorkspaceHeaderMeta,
  type WorkspaceHeaderState,
  type WorkspaceSiteLabel,
} from "./workspace-header-model";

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
  describe: (headerMeta: WorkspaceHeaderMeta) => void;
  unregister: (token: symbol) => void;
  clear: () => void;
  fail: () => void;
}

const WorkspaceContext = createContext<WorkspaceRegistration | null>(null);

const EMPTY_NAVIGATION: DashboardNavigation = { groups: [] };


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
  access,
  onProtectedStateLost,
  onLogout,
  children,
}: {
  renderedRevision: string | null;
  registered: boolean;
  contentGeneration: number;
  access: Pick<WorkspaceProjection, "organizationId" | "accessFingerprint" | "sessionRevision"> | null;
  onProtectedStateLost: () => void;
  onLogout: () => void;
  children: ReactNode;
}) {
  const router = useRouter();
  const cookieRevision = useSyncExternalStore(
    subscribeToSessionRevision,
    currentSessionRevision,
    () => renderedRevision,
  );
  const stale = registered && cookieRevision !== renderedRevision;
  const renderedRevisionRef = useRef(renderedRevision);
  const requested = useRef<string | null | undefined>(undefined);
  const retriedOnline = useRef<string | null | undefined>(undefined);
  const [returnPending, setReturnPending] = useState(false);
  const [checkAttempt, setCheckAttempt] = useState(0);
  const [checkFailed, setCheckFailed] = useState(false);
  const pendingReload = useRef(false);
  const reloadStarted = useRef(false);
  const hiddenSince = useRef<number | null>(null);
  const retryReturn = useRef<(() => void) | null>(null);
  const accessRef = useRef(access);
  const checkPending = useRef(false);
  const checkInFlight = useRef(false);
  const retryAfterCheck = useRef(false);
  const restoreView = useRef<(() => void) | null>(null);
  const checkGeneration = useRef(0);
  const resumeAfterUnmask = useRef(false);
  const leaving = useRef(false);
  const masked = stale || returnPending;

  useLayoutEffect(() => {
    renderedRevisionRef.current = renderedRevision;
  }, [renderedRevision]);

  useLayoutEffect(() => {
    if (accessRef.current?.accessFingerprint !== access?.accessFingerprint
      || accessRef.current?.organizationId !== access?.organizationId) checkGeneration.current++;
    accessRef.current = access;
  }, [access]);

  useEffect(() => {
    if (!stale) {
      requested.current = undefined;
      retriedOnline.current = undefined;
      return;
    }
    onProtectedStateLost();
    if (!navigator.onLine || leaving.current) return;
    if (requested.current === cookieRevision) return;
    requested.current = cookieRevision;
    router.refresh();
  }, [stale, cookieRevision, router, onProtectedStateLost]);

  useEffect(() => {
    function onSubmit(event: SubmitEvent) {
      const form = event.target;
      if (!event.defaultPrevented && form instanceof HTMLFormElement && form.getAttribute("action") === "/logout") {
        leaving.current = true;
        onLogout();
        closeAnnouncementRealtime();
        resetDashboardDataChanges();
      }
    }
    function onPageShow() {
      leaving.current = false;
    }
    document.addEventListener("submit", onSubmit);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      document.removeEventListener("submit", onSubmit);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [onLogout]);

  useEffect(() => {
    let pending: number | undefined;
    function onPopState() {
      const pathname = window.location.pathname;
      if (
        (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) &&
        claimDashboardHistoryRefresh({
          pathname,
          search: window.location.search,
          organizationId: accessRef.current?.organizationId ?? null,
          sessionRevision: renderedRevisionRef.current,
        })
      ) {
        window.clearTimeout(pending);
        pending = window.setTimeout(() => router.refresh(), 0);
      }
    }
    window.addEventListener("popstate", onPopState);
    return () => {
      window.clearTimeout(pending);
      window.removeEventListener("popstate", onPopState);
    };
  }, [router]);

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

  useLayoutEffect(() => {
    if (!registered) return;
    const root = document.documentElement;

    function maskForReload() {
      onProtectedStateLost();
      resumeAfterUnmask.current = false;
      restoreView.current = null;
      root.setAttribute(STALE_ATTRIBUTE, "true");
      pendingReload.current = true;
      setReturnPending(true);
    }
    function reloadFresh(manual = false) {
      checkGeneration.current++;
      checkPending.current = false;
      maskForReload();
      if (!navigator.onLine) return;
      setCheckFailed(false);
      if (reloadStarted.current && !manual) return;
      if (manual) setCheckAttempt(value => value + 1);
      reloadStarted.current = true;
      window.location.reload();
    }
    function maskForCheck() {
      resumeAfterUnmask.current = false;
      restoreView.current ??= captureViewPosition();
      root.setAttribute(STALE_ATTRIBUTE, "true");
      checkPending.current = true;
      setReturnPending(true);
    }
    function currentAccess() {
      const current = accessRef.current;
      return current && current.sessionRevision === renderedRevisionRef.current ? current : null;
    }
    async function checkAccess() {
      const expected = currentAccess();
      if (!expected?.accessFingerprint) {
        reloadFresh();
        return;
      }
      maskForCheck();
      if (!navigator.onLine) return;
      if (checkInFlight.current) return;
      checkInFlight.current = true;
      retryAfterCheck.current = false;
      setCheckFailed(false);
      setCheckAttempt(value => value + 1);
      const generation = ++checkGeneration.current;
      const revision = renderedRevisionRef.current;
      let result: AccessCheckResult;
      try {
        result = await checkWorkspaceAccess(expected.organizationId, revision);
      } catch {
        result = { kind: "unavailable" };
      } finally {
        checkInFlight.current = false;
      }
      if (pendingReload.current) return;
      if (generation !== checkGeneration.current) {
        if (checkPending.current && retryReturn.current) void checkAccess();
        return;
      }
      const sameRevision = currentSessionRevision() === revision && renderedRevisionRef.current === revision;
      const outcome = accessCheckOutcome(
        result,
        { organizationId: expected.organizationId, accessFingerprint: expected.accessFingerprint },
        sameRevision,
      );
      if (outcome === "retry") {
        if (retryAfterCheck.current && navigator.onLine) void checkAccess();
        else setCheckFailed(true);
        return;
      }
      if (outcome === "reset" || document.visibilityState === "hidden") {
        if (outcome === "reset") reloadFresh();
        return;
      }
      checkPending.current = false;
      resumeAfterUnmask.current = true;
      setReturnPending(false);
    }
    function onVisibility() {
      if (document.visibilityState === "hidden") {
        hiddenSince.current ??= Date.now();
        return;
      }
      const hiddenMs = hiddenSince.current === null ? 0 : Date.now() - hiddenSince.current;
      hiddenSince.current = null;
      const action = decideResume({
        sameRevision: currentSessionRevision() === renderedRevisionRef.current,
        reloadPending: pendingReload.current,
        checkPending: checkPending.current,
        hiddenMs,
        accessFingerprint: currentAccess()?.accessFingerprint,
      });
      if (action === "reset") reloadFresh();
      else if (action === "check") void checkAccess();
    }
    function onPageHide() {
      maskForReload();
    }
    function onPageShow(event: PageTransitionEvent) {
      if (event.persisted) reloadFresh();
    }
    function onPopState() {
      const pathname = window.location.pathname;
      if (
        (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) &&
        (pendingReload.current || checkPending.current || currentSessionRevision() !== renderedRevisionRef.current)
      ) {
        reloadFresh();
      }
    }
    function onOnline() {
      if (document.visibilityState === "hidden") return;
      if (pendingReload.current) reloadFresh();
      else if (checkPending.current) {
        retryAfterCheck.current = checkInFlight.current;
        void checkAccess();
      }
    }

    retryReturn.current = () => {
      if (pendingReload.current || !checkPending.current) reloadFresh(true);
      else if (checkInFlight.current && navigator.onLine) {
        retryAfterCheck.current = true;
        setCheckAttempt(value => value + 1);
      } else void checkAccess();
    };
    window.addEventListener("pagehide", onPageHide);
    window.addEventListener("pageshow", onPageShow);
    window.addEventListener("popstate", onPopState);
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisibility);
    if (document.visibilityState === "hidden") hiddenSince.current ??= Date.now();
    return () => {
      retryReturn.current = null;
      checkGeneration.current++;
      window.removeEventListener("pagehide", onPageHide);
      window.removeEventListener("pageshow", onPageShow);
      window.removeEventListener("popstate", onPopState);
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [registered, onProtectedStateLost]);

  useLayoutEffect(() => {
    const root = document.documentElement;
    if (masked || pendingReload.current) {
      root.setAttribute(STALE_ATTRIBUTE, "true");
      return;
    }
    root.removeAttribute(STALE_ATTRIBUTE);
    if (resumeAfterUnmask.current) {
      resumeAfterUnmask.current = false;
      restoreView.current?.();
      restoreView.current = null;
      window.dispatchEvent(new Event(WORKSPACE_RESUMED_EVENT));
    }
  }, [masked]);

  useLayoutEffect(() => () => document.documentElement.removeAttribute(STALE_ATTRIBUTE), []);

  return (
    <>
      {masked ? (
        <SessionCheckScreen attempt={checkAttempt} failed={checkFailed} onRetry={() => retryReturn.current?.()} />
      ) : null}
      <div
        key={contentGeneration}
        data-gymtrack-protected-content
        style={masked ? { display: "none" } : undefined}
      >
        {children}
      </div>
    </>
  );
}

export function DashboardShellProvider({ children }: { children: ReactNode }) {
  const [projection, setProjection] = useState<WorkspaceProjection | null>(null);
  const [headerMeta, setHeaderMeta] = useState<WorkspaceHeaderMeta | null>(null);
  const [cleared, setCleared] = useState(false);
  const currentToken = useRef<symbol | null>(null);
  const [renderedRevision, setRenderedRevision] = useState<string | null>(null);
  const [registered, setRegistered] = useState(false);
  const [contentGeneration, setContentGeneration] = useState(0);
  const lastRenderedRevision = useRef<string | null | undefined>(undefined);
  const [viewData] = useState(createViewDataStore);
  const pageUnsaved = useUnsavedChanges({ beforeUnload: true });
  const bypassUnsaved = pageUnsaved.bypass;
  const viewDataFingerprint = projection?.accessFingerprint;
  const viewDataOrganization = projection?.organizationId;
  const viewDataRevision = projection?.sessionRevision ?? null;
  const viewDataScope = useMemo<ViewDataScope | null>(() => viewDataFingerprint && viewDataOrganization
    ? { sessionRevision: viewDataRevision, organizationId: viewDataOrganization.toLowerCase(), accessFingerprint: viewDataFingerprint }
    : null, [viewDataFingerprint, viewDataOrganization, viewDataRevision]);
  const resetProtectedState = useCallback(() => {
    bypassUnsaved();
    viewData.reset();
    closeAnnouncementRealtime();
    resetDashboardDataChanges();
  }, [bypassUnsaved, viewData]);
  const resetViewData = useCallback(() => viewData.reset(), [viewData]);
  useLayoutEffect(() => {
    resetViewData();
  }, [resetViewData, viewDataScope]);

  const register = useCallback((next: WorkspaceProjection, token: symbol) => {
    currentToken.current = token;
    const revision = next.sessionRevision ?? null;
    if (lastRenderedRevision.current !== undefined && lastRenderedRevision.current !== revision) {
      closeAnnouncementRealtime();
      resetDashboardDataChanges();
      setContentGeneration(value => value + 1);
    }
    lastRenderedRevision.current = revision;
    setRenderedRevision(revision);
    setRegistered(true);
    setCleared(false);
    setProjection(previous => sameWorkspaceProjection(previous, next) ? previous : next);
  }, []);

  const describe = useCallback((next: WorkspaceHeaderMeta) => {
    setHeaderMeta(previous => sameWorkspaceHeaderMeta(previous, next) ? previous : next);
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
    setHeaderMeta(null);
    setCleared(true);
  }, []);

  const fail = useCallback(() => setCleared(true), []);

  const contextValue = useMemo(
    () => ({ register, describe, unregister, clear, fail }),
    [register, describe, unregister, clear, fail],
  );

  return (
    <WorkspaceContext.Provider value={contextValue}>
      <div className="min-h-screen bg-background text-foreground">
        <ViewDataProvider store={viewData} scope={viewDataScope}>
          <SessionStaleGate renderedRevision={renderedRevision} registered={registered} contentGeneration={contentGeneration} access={projection} onProtectedStateLost={resetProtectedState} onLogout={bypassUnsaved}>
            <UnsavedChangesProvider guard={pageUnsaved}>
              <div className="lg:flex">
                <WorkspaceFrameScope cleared={cleared} headerMeta={headerMeta} projection={projection}>{children}</WorkspaceFrameScope>
              </div>
              <DiscardChangesDialog guard={pageUnsaved} />
            </UnsavedChangesProvider>
          </SessionStaleGate>
        </ViewDataProvider>
      </div>
    </WorkspaceContext.Provider>
  );
}

function WorkspaceFrameScope({
  cleared,
  headerMeta,
  projection,
  children,
}: {
  cleared: boolean;
  headerMeta: WorkspaceHeaderMeta | null;
  projection: WorkspaceProjection | null;
  children: ReactNode;
}) {
  const searchParams = useSearchParams();
  const verified = projection !== null && matchesWorkspaceSelection(projection, searchParams);
  const headerState: WorkspaceHeaderState = verified ? "verified" : cleared ? "cleared" : "checking";
  return (
    <WorkspaceFrame
      headerMeta={verified ? headerMeta : null}
      headerState={headerState}
      projection={verified ? projection : null}
    >
      {children}
    </WorkspaceFrame>
  );
}

const WorkspaceFrame = memo(function WorkspaceFrame({
  headerMeta,
  headerState,
  projection,
  children,
}: {
  headerMeta: WorkspaceHeaderMeta | null;
  headerState: WorkspaceHeaderState;
  projection: WorkspaceProjection | null;
  children: ReactNode;
}) {
  const pathname = usePathname();
  const activeKey = activeKeyFor(pathname);
  const navigation = useMemo(() => projection
    ? dashboardNavigation({
        organizationId: projection.organizationId,
        role: projection.role,
        allowedPages: projection.allowedPages ?? ["dashboard"],
      })
    : EMPTY_NAVIGATION, [projection]);

  return (
    <DashboardFrame
      home={pathname === "/dashboard"}
      notifications={projection}
      activeKey={activeKey}
      navigation={navigation}
      headerState={headerState}
      headerMeta={headerMetaForPath(headerMeta, pathname)}
      organizationName={projection?.organizationName ?? ""}
      roleLabel={projection ? staffRoleLabel(projection.role, projection.customRoleName) : ""}
      signedInEmail={projection?.signedInEmail ?? null}
      ownPhotoVersion={projection?.ownPhotoVersion}
      showSwitchOrganization={projection?.showSwitchOrganization ?? false}
      organizationCount={projection?.organizationCount}
    >{children}</DashboardFrame>
  );
});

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
  accessFingerprint,
  allowedPages,
  announcementSummary,
  children,
  customRoleName,
  organizationCount,
  organizationId,
  organizationName,
  role,
  showSwitchOrganization,
  signedInEmail,
  ownPhotoVersion,
  sessionRevision,
  siteScope,
  trail,
  siteLabel,
}: WorkspaceProjection & {
  children: ReactNode;
  sessionRevision: string | null;
  trail?: readonly WorkspaceBreadcrumbItem[];
  siteLabel?: WorkspaceSiteLabel | null;
}) {
  const registration = useContext(WorkspaceContext);
  const pathname = usePathname();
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
        siteScope,
        signedInEmail,
        ownPhotoVersion,
        organizationCount,
        showSwitchOrganization,
        announcementSummary: receivedAnnouncementSummary(announcementSummary, Date.now()),
        accessFingerprint,
        allowedPages,
      },
      token,
    );
    return () => registration.unregister(token);
  }, [
    registration,
    sessionRevision,
    siteScope,
    organizationId,
    organizationName,
    role,
    customRoleName,
    signedInEmail,
    ownPhotoVersion,
    organizationCount,
    showSwitchOrganization,
    announcementSummary,
    accessFingerprint,
    allowedPages,
  ]);

  useLayoutEffect(() => {
    if (!registration || !verified) return;
    registration.describe({ pathname, trail: trail ?? [], siteLabel: siteLabel ?? null });
  }, [registration, verified, pathname, trail, siteLabel]);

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

export function WorkspaceScopeFailed() {
  const registration = useContext(WorkspaceContext);
  useEffect(() => {
    registration?.fail();
  }, [registration]);
  return null;
}
