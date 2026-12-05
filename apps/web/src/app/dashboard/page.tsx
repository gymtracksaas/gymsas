import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { redirect } from "next/navigation";
import { ChevronRight, MapPin } from "lucide-react";

import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { StatusPill } from "@/components/status";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import {
  getWorkspaceBootstrap,
  isSessionInvalidated,
  SESSION_INVALIDATED_REAUTH_PATH,
} from "@/lib/api/workspace-bootstrap";
import { Skeleton } from "@/components/ui/skeleton";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { dashboardViewFor } from "@/lib/ui/staff-shell";
import { resolveStaffOrganization } from "@/lib/ui/staff-workspace-routing";
import {
  DashboardNavIcon,
  type DashboardNavKey,
} from "./_components/dashboard-navigation";
import { WorkspaceScope, WorkspaceScopeClear } from "./_components/dashboard-shell";
import { DirectLoginInvitation, DirectLoginOverview } from "./_components/direct-login-invitation";
import DashboardLoading from "./loading";
import { QuickMemberSearch } from "./_components/quick-member-search";
import { checkoutCapabilities } from "./deadlines/checkout-capabilities";
import { CheckoutWorkspace } from "./deadlines/checkout-workspace";
import { CodeButton, RenewButton } from "./deadlines/checkout-triggers";
import { canCollectCash, canReadCashSummary, canRegisterAndCollect, canViewDeadlines, paymentLabels, PLAN_UNKNOWN_LABEL } from "./deadlines/contracts";
import { ReminderButtons } from "./deadlines/reminder-buttons";
import { formatMad } from "@/lib/format";
import { loadDashboardOverview } from "./payments/data";
import type { CashBucket, CashSummary } from "./payments/summary-contracts";

/** Certified outage headline. A service problem is never phrased as no access. */
const DASHBOARD_SERVICE_PROBLEM_TITLE = "Dashboard is temporarily unavailable";

/** One horizontal box for the top bar and the page content. */
const DASHBOARD_CONTAINER = "max-w-[90rem]";

type OverviewRequest = ReturnType<typeof loadDashboardOverview>;

const DASHBOARD_PADDING = "px-4 sm:px-6 lg:px-8";

const DASHBOARD_LINK_CLASS =
  "inline-flex min-h-11 w-fit items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export const dynamic = "force-dynamic";

interface DashboardSearchParams {
  organization?: string | string[];
  entry?: string | string[];
}

const DASHBOARD_LIST_NOTICE = "This list is temporarily unavailable. Try again from the dashboard.";

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const params = await searchParams;
  const directLogin = params.entry === "login";
  const result = await getWorkspaceBootstrap(directLogin);
  if (result.kind !== "ready") {
    if (isSessionInvalidated(result)) redirect(SESSION_INVALIDATED_REAUTH_PATH);
    if (result.kind === "unauthenticated") redirect("/login");
    if (result.kind === "denied") redirect("/no-access");
    if (result.kind === "credential_required") redirect("/start");
    if (result.kind === "first_site_required") redirect("/onboarding/first-site");
    const unavailable = (
      <AppScreen eyebrow={APP_EYEBROW} width="wide">
        <WorkspaceScopeClear />
        <StateCardView
          headingId="dashboard-state"
          headingLevel={1}
          state={serviceProblemState("dashboard", DASHBOARD_SERVICE_PROBLEM_TITLE)}
        />
      </AppScreen>
    );
    return directLogin && result.onboardingVerified ? (
      <DirectLoginInvitation fallback={<DashboardLoading />}>{unavailable}</DirectLoginInvitation>
    ) : unavailable;
  }

  if (directLogin && (result.context.platformAdmin || result.context.organizations.length !== 1)) {
    redirect("/start");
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
  // Never redirect the whole workspace for an empty operational site list.
  // Its meaning depends on the selected organization's lifecycle and role;
  // shared staff-shell presentation describes the correct state.

  const view = dashboardViewFor({
    organization,
    signedInEmail: result.context.user.email,
    organizationCount: result.context.organizations.length,
    platformAdmin: result.context.platformAdmin,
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
  const identityId = result.context.user.id;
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
                        <Link href={registerHref}>New member &amp; cash</Link>
                      </Button>
                    ) : null}
                    <CodeButton />
                  </div>
                ) : null}
              </section>

              <nav
                aria-label="Quick access"
                className={
                  isOwner
                    ? "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5"
                    : "grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3"
                }
              >
                <QuickAccessTile
                  href={`/dashboard/members?organization=${encodeURIComponent(organization.id)}`}
                  label="Members"
                  navKey="members"
                />
                <QuickAccessTile
                  href={`/dashboard/memberships?organization=${encodeURIComponent(organization.id)}`}
                  label="Memberships"
                  navKey="memberships"
                />
                <QuickAccessTile
                  href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}
                  label="Plans"
                  navKey="plans"
                />
                {isOwner ? (
                  <>
                    <QuickAccessTile
                      href={`/dashboard/staff?organization=${encodeURIComponent(organization.id)}`}
                      label="Staff"
                      navKey="staff"
                    />
                    <QuickAccessTile
                      href={`/dashboard/roles?organization=${encodeURIComponent(organization.id)}`}
                      label="Roles"
                      navKey="roles"
                    />
                  </>
                ) : null}
              </nav>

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

              <Card aria-labelledby="front-desk-heading" className="gap-4 rounded-2xl p-5">
                <h2 className="text-base font-semibold" id="front-desk-heading">
                  Front desk
                </h2>
                <QuickMemberSearch organizationId={organization.id} />
              </Card>

              {directLogin ? (
                <DirectLoginOverview openOverview={openOverview} fallback={dashboardWidgetLayout(
                  showCash ? <WidgetSkeleton title="Cash overview" /> : null,
                  showDeadlines ? <WidgetSkeleton title="Expiring soon" /> : null,
                  showDeadlines ? <WidgetSkeleton title="Expired" /> : null,
                )} />
              ) : dashboardWidgets(widgetOptions)}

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
                          <Link className={DASHBOARD_LINK_CLASS} href="/select-organization">
                            Choose another organization
                          </Link>
                        ) : null}
                        {view.platformAdmin ? (
                          <Link className={DASHBOARD_LINK_CLASS} href="/admin">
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

function QuickAccessTile({
  href,
  label,
  navKey,
}: {
  href: string;
  label: string;
  navKey: DashboardNavKey;
}) {
  return (
    <Link
      className="group flex min-h-[60px] items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
      href={href}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-primary">
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{label}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </Link>
  );
}

function dashboardWidgetLayout(cash: ReactNode, upcoming: ReactNode, expired: ReactNode) {
  return (
    <>
      {cash}
      {upcoming || expired ? (
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          {upcoming}
          {expired}
        </div>
      ) : null}
    </>
  );
}

function dashboardWidgets({ organizationId, identityId, showCash, showDeadlines, ledgerHref }: {
  organizationId: string;
  identityId: string;
  showCash: boolean;
  showDeadlines: boolean;
  ledgerHref: string | null;
}) {
  if (!showCash && !showDeadlines) return null;
  const overview = loadDashboardOverview(organizationId, identityId, { showCash, showDeadlines });
  return dashboardWidgetLayout(
    showCash ? (
      <Suspense fallback={<WidgetSkeleton title="Cash overview" />}>
        <CashWidget ledgerHref={ledgerHref} overview={overview} />
      </Suspense>
    ) : null,
    showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Expiring soon" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="upcoming" />
      </Suspense>
    ) : null,
    showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Expired" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="expired" />
      </Suspense>
    ) : null,
  );
}

function WidgetSkeleton({ title }: { title: string }) {
  return (
    <section aria-label={title} aria-busy="true" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">{title}</h2>
      <Skeleton className="h-20 rounded-2xl" />
    </section>
  );
}

async function DeadlineWidget({
  organizationId,
  overview,
  view,
}: {
  organizationId: string;
  overview: OverviewRequest;
  view: "upcoming" | "expired";
}) {
  const list = await overview[view];
  const expired = view === "expired";
  return (
    <DeadlineList
      empty={expired ? "No expired membership needs renewal." : "No membership expires in the next 7 days."}
      kind={expired ? "expired" : "expiring"}
      list={list}
      organizationId={organizationId}
      title={expired ? "Expired" : "Expiring soon"}
    />
  );
}

async function CashWidget({ overview, ledgerHref }: { overview: OverviewRequest; ledgerHref: string | null }) {
  const summary = await overview.summary;
  return summary ? <CashOverview ledgerHref={ledgerHref} summary={summary} /> : (
    <section aria-label="Cash overview" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Cash overview</h2>
      <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground" role="status">
        {DASHBOARD_LIST_NOTICE}
      </p>
    </section>
  );
}

function DeadlineList({
  list,
  title,
  empty,
  kind,
  organizationId,
}: {
  list: Awaited<OverviewRequest["upcoming"]>;
  title: string;
  empty: string;
  kind: "expiring" | "expired";
  organizationId: string;
}) {
  return (
    <section aria-labelledby={`${kind}-deadlines-heading`} className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold" id={`${kind}-deadlines-heading`}>
          {title}
        </h2>
        <Link
          className={DASHBOARD_LINK_CLASS}
          href={`/dashboard/deadlines?organization=${encodeURIComponent(organizationId)}&view=${kind === "expired" ? "expired" : "upcoming"}`}
        >
          View all
        </Link>
      </div>
      {!list ? (
        <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground" role="status">
          {DASHBOARD_LIST_NOTICE}
        </p>
      ) : list.items.length === 0 ? (
        <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.items.map((item) => (
            <li
              className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-background px-3.5 py-3"
              key={item.membershipId}
            >
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <Link
                  className="min-w-0 truncate font-medium text-primary underline-offset-4 hover:underline"
                  href={`/dashboard/memberships/${item.membershipId}?organization=${encodeURIComponent(organizationId)}`}
                  prefetch={false}
                >
                  {item.name}
                </Link>
                <time className="whitespace-nowrap text-sm text-muted-foreground tabular-nums" dateTime={item.date}>
                  {item.date.split("-").reverse().join("/")}
                </time>
              </div>
              <p className="min-w-0 text-xs break-words text-muted-foreground tabular-nums">
                {item.memberNumber} · {item.site} · {item.plan ?? PLAN_UNKNOWN_LABEL} · {paymentLabels[item.paymentState]}
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <RenewButton
                  membership={{
                    membershipId: item.membershipId,
                    name: item.name,
                    memberNumber: item.memberNumber,
                    site: item.site,
                  }}
                />
                <ReminderButtons date={item.date} kind={kind} name={item.name} phone={item.phone} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BucketCard({ title, bucket }: { title: string; bucket: CashBucket }) {
  return (
    <Card aria-label={title} className="gap-1.5 rounded-2xl p-4">
      <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{title}</h3>
      <p className="text-2xl font-semibold tracking-tight break-words tabular-nums">{formatMad(bucket.netAmountMinor)}</p>
      <p className="text-sm text-muted-foreground tabular-nums">{bucket.count} collection{bucket.count === 1 ? "" : "s"}</p>
      {bucket.reversedCount > 0 ? (
        <p className="text-sm text-warning-foreground tabular-nums">
          Reversed: {formatMad(bucket.reversedAmountMinor)} ({bucket.reversedCount})
        </p>
      ) : null}
    </Card>
  );
}

function CashOverview({ summary, ledgerHref }: { summary: CashSummary; ledgerHref: string | null }) {
  const breakdownRows = (
    entries: Array<{ label: string; today: CashBucket; week: CashBucket; month: CashBucket }>,
  ) => (
    <ul className="flex flex-col divide-y divide-border">
      {entries.map((entry) => (
        <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5" key={entry.label}>
          <span className="min-w-0 break-words text-sm font-medium">{entry.label}</span>
          <span className="min-w-0 text-sm break-words text-muted-foreground tabular-nums">
            Today {formatMad(entry.today.netAmountMinor)} · This week {formatMad(entry.week.netAmountMinor)} · This month {formatMad(entry.month.netAmountMinor)}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-labelledby="cash-overview-heading" className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold" id="cash-overview-heading">
          Cash overview
        </h2>
        {ledgerHref ? (
          <Link className={DASHBOARD_LINK_CLASS} href={ledgerHref}>
            Open the cash ledger
          </Link>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <BucketCard bucket={summary.today} title="Today" />
        <BucketCard bucket={summary.week} title="This week" />
        <BucketCard bucket={summary.month} title="This month" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card aria-labelledby="cash-sites-heading" className="gap-2 rounded-2xl p-5">
          <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase" id="cash-sites-heading">
            By site
          </h3>
          {summary.sites.length
            ? breakdownRows(summary.sites.map((site) => ({ label: site.siteName, ...site })))
            : <p className="text-sm text-muted-foreground">No collections yet.</p>}
        </Card>
        <Card aria-labelledby="cash-assistants-heading" className="gap-2 rounded-2xl p-5">
          <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase" id="cash-assistants-heading">
            By assistant
          </h3>
          {summary.assistants.length
            ? breakdownRows(summary.assistants.map((assistant) => ({
                label: assistant.email ?? "Unknown assistant",
                today: assistant.today,
                week: assistant.week,
                month: assistant.month,
              })))
            : <p className="text-sm text-muted-foreground">No collections yet.</p>}
        </Card>
      </div>
    </section>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words sm:text-right">{children}</dd>
    </div>
  );
}
