import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { redirect } from "next/navigation";
import { timeDashboardRender } from "@/lib/api/server-api";
import { MapPin } from "lucide-react";

import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  getWorkspaceBootstrap,
  getWorkspaceOutageBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
  type WorkspaceBootstrap,
} from "@/lib/api/workspace-bootstrap";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { dashboardViewFor } from "@/lib/ui/staff-shell";
import { resolveStaffOrganization } from "@/lib/ui/staff-workspace-routing";
import { directLoginRedirect, toStartRoutingContext } from "@/lib/auth/start-routing";
import { WorkspaceScope, WorkspaceScopeClear } from "./_components/dashboard-shell";
import { allowedWorkspacePages, canOpenWorkspacePage } from "./_lib/page-access";
import { DirectLoginCanonicalUrl, DirectLoginInvitation, DirectLoginOverview } from "./_components/direct-login-invitation";
import DashboardLoading from "./loading";
import { QuickAccessTile } from "./_components/overview/quick-access-tile";
import { CashWidgetSkeleton, DASHBOARD_LINK_CLASS, dashboardWidgetLayout, dashboardWidgets, Row, WidgetSkeleton } from "./_components/overview/overview-widgets";
import { QuickMemberSearch } from "./_components/quick-member-search";
import { checkoutCapabilities } from "./deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "./deadlines/checkout-workspace";
import { CodeButton } from "./deadlines/checkout-triggers";
import { CashSetupPrompt } from "./deadlines/cash-setup-prompt";
import { canCollectCash, canReadCashSummary, canRegisterAndCollect, canViewDeadlines, cashSetupNeeded } from "./deadlines/contracts";
import { validUuid } from "./members/contracts";
import { DASHBOARD_ENTRY_PATHS, loadDashboardOverview, type DashboardOverviewSections } from "./payments/data";
import type { MeContextOrganization, SelectedWorkspace, WorkspaceAnnouncementSummary } from "@/lib/api/me-context";

/** Certified outage headline. A service problem is never phrased as no access. */
const DASHBOARD_SERVICE_PROBLEM_TITLE = "Dashboard is temporarily unavailable";

/** One horizontal box for the top bar and the page content. */
const DASHBOARD_CONTAINER = "max-w-[90rem]";


const DASHBOARD_PADDING = "px-4 sm:px-6 lg:px-8";

export const dynamic = "force-dynamic";

interface DashboardSearchParams {
  organization?: string | string[];
  entry?: string | string[];
}


export default async function DashboardPage(props: { searchParams: Promise<DashboardSearchParams> }) {
  return timeDashboardRender(() => renderDashboard(props));
}

async function renderDashboard({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const params = await searchParams;
  const directLogin = params.entry === "login";
  if (directLogin && params.organization === undefined) return renderDirectLogin(params);
  const requested = typeof params.organization === "string" ? params.organization : undefined;
  const earlyOrganization = !directLogin && validUuid(requested) ? requested.toLowerCase() : null;
  const implicitOrganization = !directLogin && params.organization === undefined;
  if (!earlyOrganization && !implicitOrganization) return renderWorkspace(params, directLogin, null);
  const decision = Promise.withResolvers<DashboardOverviewSections | null>();
  const overview = loadDashboardOverview(earlyOrganization, null, decision.promise);
  try {
    const opened = await overview.workspace;
    if (opened.ok && streamedWorkspaceIsSufficient(opened.data)) {
      const { organization, user, organizationCount, platformAdmin, announcementSummary, accessFingerprint } = opened.data;
      decision.resolve({ showCash: canReadCashSummary(organization), showDeadlines: canViewDeadlines(organization) });
      return await renderReadyWorkspace({
        organization,
        signedInEmail: user.email,
        organizationCount,
        platformAdmin,
        identityId: user.id,
        announcementSummary,
        accessFingerprint,
        directLogin: false,
        overview,
      });
    }
    if (!opened.ok) decision.resolve(null);
    if (!opened.ok && opened.failure === "unavailable") return dashboardUnavailableScreen();
    return await renderWorkspace(params, directLogin, opened.ok ? {
      organizationId: opened.data.organization.id.toLowerCase(),
      identityId: opened.data.user.id,
      announcementSummary: opened.data.announcementSummary,
      accessFingerprint: opened.data.accessFingerprint,
      overview,
      decide: decision.resolve,
    } : null);
  } finally {
    decision.resolve(null);
  }
}

async function renderDirectLogin(params: DashboardSearchParams) {
  const decision = Promise.withResolvers<DashboardOverviewSections | null>();
  const overview = loadDashboardOverview(null, null, decision.promise);
  try {
    const opened = await overview.workspace;
    if (opened.ok && streamedWorkspaceIsSufficient(opened.data)) {
      const { organization, user, organizationCount, platformAdmin, announcementSummary, accessFingerprint } = opened.data;
      decision.resolve({ showCash: canReadCashSummary(organization), showDeadlines: canViewDeadlines(organization) });
      return await renderReadyWorkspace({
        organization,
        signedInEmail: user.email,
        organizationCount,
        platformAdmin,
        identityId: user.id,
        announcementSummary,
        accessFingerprint,
        directLogin: true,
        overview,
      });
    }
    decision.resolve(null);
    if (!opened.ok && opened.failure === "route") redirect(DASHBOARD_ENTRY_PATHS[opened.route]);
    if (!opened.ok && opened.failure === "unavailable") {
      const outage = await getWorkspaceOutageBootstrap();
      if (outage.kind !== "ready") return nonReadyWorkspace(outage, true);
    }
    return await renderWorkspace(params, true, null);
  } finally {
    decision.resolve(null);
  }
}

function streamedWorkspaceIsSufficient(workspace: SelectedWorkspace): boolean {
  const { organization } = workspace;
  return workspace.organizationCount >= 1 && !(organization.role === "owner" && organization.status === "provisioning");
}

function dashboardUnavailableScreen() {
  return (
    <AppScreen eyebrow={APP_EYEBROW} width="wide">
      <WorkspaceScopeClear />
      <StateCardView
        headingId="dashboard-state"
        headingLevel={1}
        state={serviceProblemState("dashboard", DASHBOARD_SERVICE_PROBLEM_TITLE)}
      />
    </AppScreen>
  );
}

function nonReadyWorkspace(result: Exclude<WorkspaceBootstrap, { kind: "ready" }>, directLogin: boolean) {
  if (isSessionInvalidated(result)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
  if (result.kind === "unauthenticated") redirect("/login");
  if (result.kind === "denied") redirect("/no-access");
  if (result.kind === "credential_required") redirect("/start");
  if (result.kind === "first_site_required") redirect("/onboarding/first-site");
  const unavailable = dashboardUnavailableScreen();
  return directLogin && result.onboardingVerified ? (
    <DirectLoginInvitation fallback={<DashboardLoading />}>{unavailable}</DirectLoginInvitation>
  ) : unavailable;
}

async function renderWorkspace(
  params: DashboardSearchParams,
  directLogin: boolean,
  early: {
    organizationId: string;
    identityId: string;
    announcementSummary?: WorkspaceAnnouncementSummary | null;
    accessFingerprint?: string;
    overview: ReturnType<typeof loadDashboardOverview>;
    decide: (sections: DashboardOverviewSections) => void;
  } | null,
) {
  const result = await getWorkspaceBootstrap(directLogin);
  if (result.kind !== "ready") return nonReadyWorkspace(result, directLogin);

  if (directLogin) {
    const destination = directLoginRedirect(toStartRoutingContext({ ok: true, context: result.context }));
    if (destination) redirect(destination);
  }

  const selection = resolveStaffOrganization(
    result.context.organizations,
    params.organization,
  );
  if (selection.kind === "no-membership") redirect("/no-access");
  if (selection.kind === "choose") redirect("/select-organization");
  if (selection.kind === "invalid") {
    // A single organization can recover to its implicit, verified selection.
    // Multiple organizations must be explicitly selected at the chooser.
    if (result.context.organizations.length > 1) redirect("/select-organization");
    redirect("/dashboard");
  }
  const organization = selection.organization;
  const identityId = result.context.user.id;
  const reusable = early && early.identityId === identityId && early.organizationId === organization.id.toLowerCase();
  if (reusable) early.decide({ showCash: canReadCashSummary(organization), showDeadlines: canViewDeadlines(organization) });
  return renderReadyWorkspace({
    organization,
    signedInEmail: result.context.user.email,
    organizationCount: result.context.organizations.length,
    platformAdmin: result.context.platformAdmin,
    identityId,
    announcementSummary: reusable ? early.announcementSummary : undefined,
    accessFingerprint: reusable ? early.accessFingerprint : undefined,
    directLogin,
    overview: reusable ? early.overview : undefined,
  });
}

async function renderReadyWorkspace({
  organization,
  signedInEmail,
  organizationCount,
  platformAdmin,
  identityId,
  announcementSummary,
  accessFingerprint,
  directLogin,
  overview: startedOverview,
}: {
  organization: MeContextOrganization;
  signedInEmail: string | null;
  organizationCount: number;
  platformAdmin: boolean;
  identityId: string;
  announcementSummary?: WorkspaceAnnouncementSummary | null;
  accessFingerprint?: string;
  directLogin: boolean;
  overview?: ReturnType<typeof loadDashboardOverview>;
}) {
  // Never redirect the whole workspace for an empty operational site list.
  // Its meaning depends on the selected organization's lifecycle and role;
  // shared staff-shell presentation describes the correct state.

  const view = dashboardViewFor({
    organization,
    signedInEmail,
    organizationCount,
    platformAdmin,
  });
  const sites = view.sites;

  const singleSite = sites.kind === "list" && sites.sites.length === 1 ? sites.sites[0] : null;
  const isOwner = organization.role === "owner";
  const organizationQuery = encodeURIComponent(organization.id);
  const registerHref = canRegisterAndCollect(organization)
    ? `/dashboard/members/register?organization=${organizationQuery}`
    : null;
  const ledgerHref = isOwner ? `/dashboard/payments?organization=${organizationQuery}` : null;
  const showCash = canReadCashSummary(organization);
  const showDeadlines = canViewDeadlines(organization);
  const sessionRevision = (await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null;
  const organizationId = organization.id;
  const widgetOptions = { organizationId, identityId, showCash, showDeadlines, ledgerHref };
  async function openOverview() {
    "use server";
    return dashboardWidgets(widgetOptions);
  }

  const workspace = (
    <WorkspaceScope
      sessionRevision={sessionRevision}
      organizationId={organization.id}
      organizationName={view.organizationName}
      role={organization.role}
      customRoleName={organization.customRole?.name}
      signedInEmail={view.signedInEmail}
      organizationCount={view.organizationCount}
      showSwitchOrganization={view.organizationCount > 1}
      announcementSummary={announcementSummary}
      accessFingerprint={accessFingerprint}
      allowedPages={allowedWorkspacePages(organization)}
    >
      <main className="min-w-0">
        <div className={DASHBOARD_CONTAINER}>
            <div
              className={`flex flex-wrap items-center justify-between gap-3 pt-5 lg:min-h-[72px] lg:border-b lg:border-border lg:py-4 ${DASHBOARD_PADDING}`}
            >
              <nav aria-label="Breadcrumb" className="min-w-0 text-[13px] text-muted-foreground">
                <ol className="flex min-w-0 flex-wrap items-center gap-1.5">
                  <li>Gymtrack</li>
                  <li aria-hidden="true">/</li>
                  <li className="max-w-[14rem] truncate" title={view.organizationName}>
                    {view.organizationName}
                  </li>
                  <li aria-hidden="true">/</li>
                  <li aria-current="page" className="font-medium text-foreground">
                    Dashboard
                  </li>
                </ol>
              </nav>

              {/* The context has no dashboard-level site selection, so this is a
                  factual label only: one operational site can be named, several
                  are reported as a count, and none renders nothing. */}
              {singleSite ? (
                <div className="inline-flex h-9 max-w-full items-center gap-2 rounded-lg border border-border bg-card px-3 text-sm">
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-primary" />
                  <span className="truncate font-medium">{singleSite.name}</span>
                  <span className="truncate text-muted-foreground">{singleSite.timezone}</span>
                </div>
              ) : sites.kind === "list" ? (
                <div className="inline-flex h-9 max-w-full items-center rounded-lg border border-border bg-card px-3 text-sm font-medium">
                  {sites.summary}
                </div>
              ) : null}
            </div>

            <div className={`flex flex-col gap-4 pt-6 pb-10 ${DASHBOARD_PADDING}`}>
              <CheckoutWorkspace capabilities={checkoutCapabilities(organization)} key={organization.id}>
              <section aria-labelledby="dashboard-heading" className="flex flex-col gap-3">
                <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
                  <h1
                    className="max-w-full text-3xl font-semibold tracking-tight break-words sm:text-4xl"
                    id="dashboard-heading"
                  >
                    {view.organizationName}
                  </h1>
                  <StatusPill label={view.role.label} tone={view.role.tone} />
                  <StatusPill label={view.lifecycle.label} tone={view.lifecycle.tone} />
                </div>
                <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">
                  {view.role.description}
                </p>
                {registerHref || canCollectCash(organization) ? (
                  <div className="flex min-w-0 flex-wrap items-center gap-2">
                    {registerHref ? (
                      <Button asChild className="min-h-11">
                        <Link href={registerHref} prefetch={false}>New member &amp; cash</Link>
                      </Button>
                    ) : null}
                    <CodeButton />
                  </div>
                ) : null}
              </section>

              {cashSetupNeeded(organization) ? <CashSetupPrompt /> : null}

              {(() => {
                const showMembers = canOpenWorkspacePage(organization, "members");
                const showMemberships = canOpenWorkspacePage(organization, "memberships");
                const showPlans = canOpenWorkspacePage(organization, "plans");
                const showStaff = canOpenWorkspacePage(organization, "staff");
                const showRoles = canOpenWorkspacePage(organization, "roles");
                const quickAccessCount = [showMembers, showMemberships, showPlans, showStaff, showRoles].filter(Boolean).length;
                if (quickAccessCount === 0) return null;
                return (
                  <nav
                    aria-label="Quick access"
                    className={
                      quickAccessCount > 3
                        ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
                        : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                    }
                  >
                    {showMembers ? (
                      <QuickAccessTile
                        href={`/dashboard/members?organization=${encodeURIComponent(organization.id)}`}
                        label="Members"
                        navKey="members"
                      />
                    ) : null}
                    {showMemberships ? (
                      <QuickAccessTile
                        href={`/dashboard/memberships?organization=${encodeURIComponent(organization.id)}`}
                        label="Memberships"
                        navKey="memberships"
                      />
                    ) : null}
                    {showPlans ? (
                      <QuickAccessTile
                        href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}
                        label="Plans"
                        navKey="plans"
                      />
                    ) : null}
                    {showStaff ? (
                      <QuickAccessTile
                        href={`/dashboard/staff?organization=${encodeURIComponent(organization.id)}`}
                        label="Staff"
                        navKey="staff"
                      />
                    ) : null}
                    {showRoles ? (
                      <QuickAccessTile
                        href={`/dashboard/roles?organization=${encodeURIComponent(organization.id)}`}
                        label="Roles"
                        navKey="roles"
                      />
                    ) : null}
                  </nav>
                );
              })()}

              {view.workspace.mode !== "operational" ? (
                <section
                  aria-labelledby="workspace-state-heading"
                  className="rounded-2xl border border-border bg-card p-5"
                >
                  <h2 className="text-base font-semibold" id="workspace-state-heading">
                    {view.workspace.title}
                  </h2>
                  <p className="mt-2 text-sm leading-relaxed text-muted-foreground">
                    {view.workspace.description}
                  </p>
                </section>
              ) : null}

              {canOpenWorkspacePage(organization, "members") ? (
              <Card aria-labelledby="front-desk-heading" className="gap-4 rounded-2xl p-5">
                <h2 className="text-base font-semibold" id="front-desk-heading">
                  Front desk
                </h2>
                <QuickMemberSearch organizationId={organization.id} />
              </Card>
              ) : null}

              {directLogin ? <DirectLoginCanonicalUrl organizationId={organization.id} /> : null}
              {directLogin && !startedOverview ? (
                <DirectLoginOverview openOverview={openOverview} fallback={dashboardWidgetLayout(
                  showDeadlines ? <WidgetSkeleton title="Expiring soon" /> : null,
                  showDeadlines ? <WidgetSkeleton title="Expired" /> : null,
                  showCash ? <CashWidgetSkeleton /> : null,
                )} />
              ) : dashboardWidgets({ ...widgetOptions, overview: startedOverview })}

              <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
                <Card aria-labelledby="sites-heading" className="gap-4 rounded-2xl p-5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold" id="sites-heading">
                      Sites
                    </h2>
                    {sites.kind === "list" ? (
                      <>
                        <span aria-hidden="true" className="text-[13px] text-muted-foreground tabular-nums">
                          {sites.sites.length}
                        </span>
                        <span className="sr-only">{sites.summary}</span>
                      </>
                    ) : null}
                  </div>

                  {sites.kind === "empty" ? (
                    <>
                      <p className="rounded-xl border border-border bg-background px-4 py-3 text-sm leading-relaxed">
                        {sites.summary}
                      </p>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {sites.explanation}
                      </p>
                    </>
                  ) : (
                    <>
                      <ul className="flex flex-col gap-2">
                        {sites.sites.map((site) => (
                          <li
                            className="flex items-center gap-3.5 rounded-xl border border-border bg-background px-3.5 py-3.5"
                            key={site.id}
                          >
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-primary">
                              <MapPin aria-hidden="true" className="size-[18px]" />
                            </span>
                            <span className="min-w-0 flex-1">
                              <span className="block text-sm font-semibold break-words">
                                {site.name}
                              </span>
                              <span className="mt-1 block text-xs tracking-[0.04em] text-muted-foreground uppercase">
                                {sites.siteCaption} · {site.timezone}
                              </span>
                            </span>
                          </li>
                        ))}
                      </ul>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {sites.explanation}
                      </p>
                    </>
                  )}
                </Card>

                <div className="flex flex-col gap-4">
                  <div className="grid gap-4 sm:grid-cols-2">
                    <Card aria-labelledby="role-heading" className="gap-2 rounded-2xl p-5">
                      <h2
                        className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase"
                        id="role-heading"
                      >
                        Role
                      </h2>
                      <p className="text-2xl font-semibold tracking-tight break-words">
                        {view.role.label}
                      </p>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {view.role.description}
                      </p>
                    </Card>

                    <Card aria-labelledby="lifecycle-heading" className="gap-2 rounded-2xl p-5">
                      <h2
                        className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase"
                        id="lifecycle-heading"
                      >
                        Lifecycle
                      </h2>
                      <p className="text-2xl font-semibold tracking-tight break-words">
                        {view.lifecycle.label}
                      </p>
                      <p className="text-sm leading-relaxed text-muted-foreground">
                        {view.lifecycle.description}
                      </p>
                    </Card>
                  </div>

                  <Card aria-labelledby="access-heading" className="gap-4 rounded-2xl p-5">
                    <h2 className="text-base font-semibold" id="access-heading">
                      Organization and access
                    </h2>
                    <dl className="flex flex-col divide-y divide-border">
                      <Row label="Signed in as">
                        {view.signedInEmail ?? "This Gymtrack account"}
                      </Row>
                      <Row label="Organizations">
                        {view.organizationCount === 1
                          ? "This is the only organization on your account."
                          : `Staff in ${view.organizationCount} organizations.`}
                      </Row>
                    </dl>
                    {view.organizationCount > 1 || view.platformAdmin ? (
                      <div className="flex flex-wrap items-center gap-x-5 gap-y-1">
                        {view.organizationCount > 1 ? (
                          <Link className={DASHBOARD_LINK_CLASS} href="/select-organization" prefetch={false}>
                            Choose another organization
                          </Link>
                        ) : null}
                        {view.platformAdmin ? (
                          <Link className={DASHBOARD_LINK_CLASS} href="/admin" prefetch={false}>
                            Platform administration
                          </Link>
                        ) : null}
                      </div>
                    ) : null}
                  </Card>
                </div>
              </div>
              </CheckoutWorkspace>
            </div>
        </div>
      </main>
    </WorkspaceScope>
  );
  return directLogin ? (
    <DirectLoginInvitation fallback={<DashboardLoading />}>{workspace}</DirectLoginInvitation>
  ) : workspace;
}
