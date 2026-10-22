import type { ReactNode } from "react";
import Link from "next/link";
import { redirect } from "next/navigation";

import { ActionLink, LogoutForm, SECONDARY_ACTION_CLASS } from "@/components/actions";
import { AppScreen } from "@/components/app-screen";
import { StateCardView } from "@/components/state-card";
import { SectionNote, StatusPill } from "@/components/status";
import { getCredentialOnboarding } from "@/lib/api/credential-onboarding";
import { getMeContext } from "@/lib/api/me-context";
import { APP_EYEBROW, staffRoleLabel, serviceProblemState } from "@/lib/ui/presentation";
import { DASHBOARD_EYEBROW, dashboardViewFor } from "@/lib/ui/staff-shell";
import { resolveStaffOrganization } from "@/lib/ui/staff-workspace-routing";

/**
 * Owner / manager application shell (Wave 1).
 *
 * Server component; the `?organization=` query value is never trusted on
 * its own — it is validated against the request-scoped `/v1/me/context`
 * result on every request. Membership and plan tools live in their own routes.
 *
 * Presentation only: every failure mapping, redirect and site filter below is
 * unchanged from the certified GYM-31 shell. What this page now adds is a
 * hierarchy a staff member can act on — organization, role, lifecycle, and the
 * sites that role can actually reach — plus a discovery path to organization
 * switching when there is more than one organization.
 */

/** Certified outage headline. A service problem is never phrased as no access. */
const DASHBOARD_SERVICE_PROBLEM_TITLE = "Dashboard is temporarily unavailable";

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

  return (
    <main className="min-h-screen bg-slate-950 px-4 py-6 text-white sm:px-6 sm:py-10">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-8">
        <header className="flex flex-col gap-5 border-b border-slate-800 pb-6 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400">
              {DASHBOARD_EYEBROW}
            </p>
            <h1 className="mt-2 break-words text-2xl font-semibold tracking-tight sm:text-3xl">
              {view.organizationName}
            </h1>
            <div className="mt-3 flex flex-wrap items-center gap-2">
              <StatusPill label={view.role.label} tone={view.role.tone} />
              <StatusPill label={view.lifecycle.label} tone={view.lifecycle.tone} />
            </div>
            <SectionNote>{view.role.description}</SectionNote>
          </div>

          <nav
            aria-label="Workspace actions"
            className="flex flex-col gap-3 sm:max-w-[15rem] sm:items-stretch"
          >
            <Link
              className={SECONDARY_ACTION_CLASS}
              href={`/dashboard/members?organization=${encodeURIComponent(organization.id)}`}
            >
              Members
            </Link>
            <Link
              className={SECONDARY_ACTION_CLASS}
              href={`/dashboard/plans?organization=${encodeURIComponent(organization.id)}`}
            >
              Plans
            </Link>
            {/* Owner-only staff access management (GYM-85). The API also
                rejects a non-Owner, so this is convenience, not the control. */}
            {organization.role === "owner" ? (
              <Link
                className={SECONDARY_ACTION_CLASS}
                href={`/dashboard/staff?organization=${encodeURIComponent(organization.id)}`}
              >
                Staff
              </Link>
            ) : null}
            {/* Owner-only custom role management (GYM-82). Same truth as the
                staff entry: the API refuses every non-Owner. */}
            {organization.role === "owner" ? (
              <Link
                className={SECONDARY_ACTION_CLASS}
                href={`/dashboard/roles?organization=${encodeURIComponent(organization.id)}`}
              >
                Roles
              </Link>
            ) : null}
            {view.organizationCount > 1 ? (
              <Link
                className={SECONDARY_ACTION_CLASS}
                href="/select-organization"
              >
                Switch organization ({view.organizationCount})
              </Link>
            ) : null}
            <Link
              className={SECONDARY_ACTION_CLASS}
              href={`/dashboard/memberships?organization=${encodeURIComponent(organization.id)}`}
            >
              Memberships
            </Link>
            {view.platformAdmin ? (
              <Link className={SECONDARY_ACTION_CLASS} href="/admin">
                Platform administration
              </Link>
            ) : null}
            {/* POST target provided by Agent 3 (feat/auth-wave1-web-supabase). */}
            <LogoutForm />
          </nav>
        </header>

        {view.workspace.mode !== "operational" ? (
          <section
            aria-labelledby="workspace-state-heading"
            className="rounded-2xl border border-slate-700 bg-slate-900 px-4 py-4 sm:px-5"
          >
            <h2 className="text-lg font-semibold" id="workspace-state-heading">
              {view.workspace.title}
            </h2>
            <p className="mt-2 leading-relaxed text-slate-300">
              {view.workspace.description}
            </p>
          </section>
        ) : null}

        <section aria-labelledby="sites-heading">
          <h2 className="text-lg font-semibold tracking-tight" id="sites-heading">
            Sites
          </h2>
          {sites.kind === "empty" ? (
            <>
              <p className="mt-3 rounded-xl border border-slate-800 bg-slate-900 px-4 py-4 leading-relaxed text-white">
                {sites.summary}
              </p>
              <SectionNote>{sites.explanation}</SectionNote>
            </>
          ) : (
            <>
              <SectionNote>{sites.headline}</SectionNote>
              <ul className="mt-4 grid gap-3 sm:grid-cols-2">
                {sites.sites.map((site) => (
                  <li
                    key={site.id}
                    className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-3"
                  >
                    <span className="block break-words font-medium text-white">{site.name}</span>
                    <span className="mt-1 block text-xs uppercase tracking-wide text-slate-400">
                      {sites.siteCaption} · {site.timezone}
                    </span>
                  </li>
                ))}
              </ul>
              <SectionNote>{sites.explanation}</SectionNote>
            </>
          )}
        </section>

        <section aria-labelledby="access-heading">
          <h2 className="text-lg font-semibold tracking-tight" id="access-heading">
            Organization and access
          </h2>
          <dl className="mt-4 divide-y divide-slate-800 rounded-2xl border border-slate-800 bg-slate-900 px-4 sm:px-5">
            <Row label="Signed in as">
              {view.signedInEmail ?? "This Gymtrack account"}
            </Row>
            <Row label="Role">
              {staffRoleLabel(organization.role, organization.customRole?.name)} — {view.role.description}
            </Row>
            <Row label="Lifecycle">
              {view.lifecycle.label} — {view.lifecycle.description}
            </Row>
            <Row label="Organizations">
              {view.organizationCount === 1
                ? "This is the only organization on your account."
                : `Staff in ${view.organizationCount} organizations.`}
            </Row>
          </dl>
          {view.organizationCount > 1 ? (
            <div className="mt-4">
              <ActionLink emphasis="secondary" href="/select-organization">
                Choose another organization
              </ActionLink>
            </div>
          ) : null}
        </section>
      </div>
    </main>
  );
}

function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3 sm:flex-row sm:items-baseline sm:gap-4">
      <dt className="text-xs font-semibold uppercase tracking-wide text-slate-400 sm:w-40 sm:shrink-0">
        {label}
      </dt>
      <dd className="break-words text-sm leading-relaxed text-slate-200">{children}</dd>
    </div>
  );
}
