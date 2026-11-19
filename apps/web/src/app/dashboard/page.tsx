import type { ReactNode } from "react";
import Link from "next/link";
import { cookies } from "next/headers";
import { SESSION_REVISION_COOKIE } from "@/lib/auth/session-revision";
import { redirect } from "next/navigation";
import { ChevronRight, MapPin } from "lucide-react";

import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { StatusPill } from "@/components/status";
import { Card } from "@/components/ui/card";
import { getCredentialOnboarding } from "@/lib/api/credential-onboarding";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW, serviceProblemState } from "@/lib/ui/presentation";
import { DASHBOARD_EYEBROW, dashboardViewFor } from "@/lib/ui/staff-shell";
import { resolveStaffOrganization } from "@/lib/ui/staff-workspace-routing";
import {
  DashboardNavIcon,
  type DashboardNavKey,
} from "./_components/dashboard-navigation";
import { WorkspaceScope, WorkspaceScopeClear } from "./_components/dashboard-shell";

/**
 * Owner / manager dashboard landing screen.
 *
 * Server component; the `?organization=` query value is never trusted on its
 * own — it is validated against the request-scoped `/v1/me/context` result on
 * every request. Membership and plan tools live in their own routes.
 *
 * Presentation only: every failure mapping, redirect and site filter below is
 * unchanged from the certified GYM-31 shell. The frame is rendered by this page
 * rather than a `layout.tsx` so sibling routes under `/dashboard/*` keep their
 * current chrome.
 */

/** Certified outage headline. A service problem is never phrased as no access. */
const DASHBOARD_SERVICE_PROBLEM_TITLE = "Dashboard is temporarily unavailable";

/** One horizontal box for the top bar and the page content. */
const DASHBOARD_CONTAINER = "max-w-[90rem]";

const DASHBOARD_PADDING = "px-4 sm:px-6 lg:px-8";

const DASHBOARD_LINK_CLASS =
  "inline-flex min-h-11 w-fit items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export const dynamic = "force-dynamic";

interface DashboardSearchParams {
  organization?: string | string[];
}

export default async function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const result = await getMeContext();

  if (!result.ok) {
    if (result.reason === "unauthenticated") redirect("/login");
    if (result.reason === "forbidden") redirect("/no-access");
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

  const selection = resolveStaffOrganization(
    result.context.organizations,
    (await searchParams).organization,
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
  if (organization.role === "owner" && organization.status === "provisioning") {
    const onboarding = await getCredentialOnboarding();
    if (onboarding.kind === "loaded" && onboarding.status.nextStep === "create_first_site") redirect("/onboarding/first-site");
  }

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

  return (
    <WorkspaceScope
      sessionRevision={(await cookies()).get(SESSION_REVISION_COOKIE)?.value ?? null}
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
                  <span aria-hidden="true" className="size-1.5 shrink-0 rounded-full bg-emerald-400" />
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
              <section aria-labelledby="dashboard-heading" className="flex flex-col gap-3">
                <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
                  {DASHBOARD_EYEBROW}
                </p>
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

              <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
                <Card aria-labelledby="sites-heading" className="gap-4 rounded-2xl p-5">
                  <div className="flex items-center gap-2">
                    <h2 className="text-base font-semibold" id="sites-heading">
                      Sites
                    </h2>
                    {sites.kind === "list" ? (
                      <>
                        <span aria-hidden="true" className="text-[13px] text-muted-foreground">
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
                            <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-card text-emerald-400">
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
            </div>
        </div>
      </main>
    </WorkspaceScope>
  );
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
      className="group flex min-h-[60px] items-center gap-3 rounded-2xl border border-border bg-card px-3.5 py-3 transition-colors hover:border-foreground/20 hover:bg-muted/40 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none"
      href={href}
    >
      <span className="flex size-9 shrink-0 items-center justify-center rounded-xl border border-border bg-muted text-emerald-400">
        <DashboardNavIcon navKey={navKey} />
      </span>
      <span className="min-w-0 flex-1 truncate text-sm font-semibold">{label}</span>
      <ChevronRight aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
    </Link>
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
