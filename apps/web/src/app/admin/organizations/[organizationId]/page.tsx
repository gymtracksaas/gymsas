import { cache } from "react";

import Link from "next/link";
import { notFound } from "next/navigation";

import {
  adminLifecycleCommands,
  canRequestAdminActivation,
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  formatAdminTimestamp,
  loadAdminOrganizationWorkspace,
} from "@/lib/api/admin";
import {
  CreateSiteForm,
  LifecycleCommandForm,
  OwnerInvitationForm,
  RevokeOwnerInvitationForm,
  UpdateOrganizationForm,
  UpdateSiteForm,
} from "@/app/admin/admin-forms";
import { LifecycleStatusBadge, ReadinessBadge } from "../../_components/admin-badge";
import { SectionNav } from "./_components/section-nav";
import { WORKSPACE_SECTIONS } from "./_components/workspace-sections";

/**
 * Organization detail — the Admin Lite onboarding workspace (GYM-32, B8).
 *
 * Everything here is a thin presentation of what the API reports. The NestJS
 * service layer remains the authoritative business boundary: slug immutability,
 * the single-site/Owner readiness rule, the exactly-one-active-Owner rule and
 * the legal lifecycle transitions are all re-checked server-side. This page
 * only uses those facts to avoid offering a command that would be rejected.
 */
export const dynamic = "force-dynamic";

/**
 * One workspace load per request, shared by `generateMetadata` and the page.
 *
 * The loader fans out to several Admin sub-resources, so calling it twice would
 * double every request this page makes. `cache()` is React's per-request
 * memoisation, so both callers get the same result object from a single fetch.
 * The loader itself is untouched: this wraps it, it does not re-implement it.
 */
const loadWorkspace = cache(loadAdminOrganizationWorkspace);

/**
 * The organization name, as the page and tab title.
 *
 * The page previously set no title of its own, which meant it inherited
 * "Organizations" from the list — so two open Admin tabs were titled
 * identically and neither said which gym was open. The name is already the `h1`
 * a few lines further down; this only repeats it where the browser looks.
 *
 * The title stays *relative*, so the layout's template still appends
 * "· Platform Admin" and this page keeps the same product suffix as its
 * neighbours. It is never built by concatenating a suffix here.
 */
export async function generateMetadata({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}): Promise<{ title: string }> {
  const { organizationId } = await params;
  const state = await loadWorkspace(organizationId);
  if (state.kind !== "loaded") return { title: "Organization" };
  return { title: state.workspace.organization.name };
}

/**
 * Anchor target styling: `scroll-mt` keeps a jumped-to heading clear of any
 * sticky chrome, so an in-page link never hides the thing it links to.
 */
const sectionClass =
  "scroll-mt-24 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:p-6";

function UnavailableState({ message }: { message: string }) {
  return (
    <section
      role="alert"
      className="rounded-2xl border border-amber-900 bg-slate-900 p-6"
    >
      <h1 className="text-xl font-semibold">Organization data could not be loaded</h1>
      <p className="mt-2 text-slate-300">
        Gymtrack did not return the Admin organization data, so no result is
        being shown.
      </p>
      <p className="mt-2 text-sm text-slate-400">{message}</p>
      <Link
        className="mt-5 inline-block text-emerald-300 hover:text-emerald-200"
        href="/admin/organizations"
      >
        Return to organizations
      </Link>
    </section>
  );
}

export default async function OrganizationDetailPage({
  params,
}: {
  params: Promise<{ organizationId: string }>;
}) {
  const { organizationId } = await params;
  const state = await loadWorkspace(organizationId);

  if (state.kind === "not_found") notFound();
  if (state.kind === "unavailable") {
    return <UnavailableState message={state.message} />;
  }

  const { organization, sites, readiness, invitations } = state.workspace;
  const setupState = describeAdminSetupState(readiness);
  const ownerState = describeAdminOwnerState(readiness, invitations);
  const hasActiveOwner = readiness.activeOwnerCount > 0;
  const status = organization.status;
  const commands = adminLifecycleCommands(status);
  const { overview, sites: sitesSection, readiness: readinessSection, ownerInvitation: ownerSection } =
    WORKSPACE_SECTIONS;

  return (
    <section>
      <Link className="text-sm text-slate-400 hover:text-white" href="/admin/organizations">
        ← Organizations
      </Link>
      <div className="mt-4 flex flex-wrap items-start justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
            Organization workspace
          </p>
          <h1 className="mt-2 text-3xl font-semibold">{organization.name}</h1>
          <p className="mt-2 text-slate-300">
            {organization.slug} · {describeAdminSiteState(sites.length)} · {ownerState.label}
          </p>
        </div>
        <div className="rounded-xl border border-slate-800 bg-slate-900 px-4 py-3">
          <p className="text-xs uppercase tracking-wide text-slate-400">
            Lifecycle status
          </p>
          <p className="mt-1 font-semibold">
            <LifecycleStatusBadge status={status} />
          </p>
        </div>
      </div>

      <SectionNav />

      <div className="mt-8 grid min-w-0 gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
        <div className="min-w-0 space-y-6">
          <section
            aria-labelledby={overview.headingId}
            className={sectionClass}
            id={overview.id}
          >
            <h2 className="text-xl font-semibold" id={overview.headingId}>
              Organization details
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              Slug <span className="font-mono">{organization.slug}</span> is fixed
              after creation, and lifecycle status only changes through the
              commands in Setup readiness.
            </p>
            <div className="mt-5">
              <UpdateOrganizationForm organization={organization} />
            </div>
          </section>

          <section
            aria-labelledby={sitesSection.headingId}
            className={sectionClass}
            id={sitesSection.id}
          >
            <h2 className="text-xl font-semibold" id={sitesSection.headingId}>
              Sites
            </h2>
            <p className="mt-1 text-sm text-slate-400">
              {describeAdminSiteState(sites.length)} configured. At least one is
              required before activation.
            </p>
            {sites.length > 0 ? (
              <ul className="mt-5 space-y-3">
                {sites.map((site) => (
                  <li
                    key={site.id}
                    className="rounded-xl border border-slate-800 bg-slate-950/60 p-4"
                  >
                    <UpdateSiteForm
                      organizationId={organization.id}
                      site={site}
                    />
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-5 rounded-lg border border-dashed border-slate-700 px-4 py-5 text-sm text-slate-400">
                No sites yet. Add at least one before activating.
              </p>
            )}
            <div className="mt-5 border-t border-slate-800 pt-5">
              <h3 className="mb-3 font-semibold">Add a site</h3>
              <CreateSiteForm
                organizationId={organization.id}
                defaultTimezone={organization.timezone}
              />
            </div>
          </section>
        </div>

        <aside className="min-w-0 space-y-6">
          <section
            aria-labelledby={readinessSection.headingId}
            className={sectionClass}
            id={readinessSection.id}
          >
            <div className="flex flex-wrap items-center justify-between gap-3">
              <h2 className="text-xl font-semibold" id={readinessSection.headingId}>
                Setup readiness
              </h2>
              <ReadinessBadge ready={setupState.ready} />
            </div>
            <dl className="mt-5 space-y-3 text-sm">
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Sites</dt>
                <dd>{readiness.siteCount}</dd>
              </div>
              <div className="flex justify-between gap-4">
                <dt className="text-slate-400">Active Owners</dt>
                <dd>{readiness.activeOwnerCount}</dd>
              </div>
            </dl>
            {setupState.requirements.length > 0 ? (
              <div className="mt-5">
                <h3 className="text-sm font-semibold">Required before activation</h3>
                <ul className="mt-2 list-inside list-disc space-y-1 text-sm text-amber-200">
                  {setupState.requirements.map((requirement) => (
                    <li key={requirement}>{requirement}</li>
                  ))}
                </ul>
              </div>
            ) : null}
            <div className="mt-6 space-y-3 border-t border-slate-800 pt-5">
              {commands.map((command) => (
                <LifecycleCommandForm
                  key={command}
                  organizationId={organization.id}
                  command={command}
                  disabled={
                    command === "activate" &&
                    !canRequestAdminActivation(status, readiness)
                  }
                />
              ))}
              {commands.includes("activate") &&
              !canRequestAdminActivation(status, readiness) ? (
                <p className="text-xs text-slate-400">
                  Activation becomes available once every setup requirement is
                  met. Gymtrack re-checks them when you submit.
                </p>
              ) : null}
              {commands.includes("suspend") ? (
                <p className="text-xs text-slate-400">
                  Suspending restricts operational access. Owners retain
                  limited read access, while Managers cannot use operational
                  sites. Gymtrack keeps the organization data and Owner
                  membership.
                </p>
              ) : null}
            </div>
          </section>

          <section
            aria-labelledby={ownerSection.headingId}
            className={sectionClass}
            id={ownerSection.id}
          >
            <h2 className="text-xl font-semibold" id={ownerSection.headingId}>
              First Owner
            </h2>
            <p className="mt-2 text-sm text-slate-300">
              {readiness.activeOwnerCount === 1
                ? "One active Owner membership is set up."
                : readiness.activeOwnerCount > 1
                  ? `${readiness.activeOwnerCount} active Owner memberships are present. Gymtrack requires exactly one before activation.`
                  : "No active Owner membership is set up yet."}
            </p>
            {invitations.length > 0 ? (
              <div className="mt-4 space-y-3">
                <h3 className="text-sm font-semibold">Pending invitations</h3>
                {invitations.map((invitation) => (
                  <div
                    key={invitation.id}
                    className="rounded-lg border border-slate-800 bg-slate-950/60 p-3"
                  >
                    <p className="break-all font-medium">{invitation.targetEmail}</p>
                    <dl className="mt-2 grid grid-cols-2 gap-x-4 gap-y-1 text-xs sm:grid-cols-4">
                      <div className="min-w-0">
                        <dt className="text-slate-400">Role</dt>
                        <dd className="break-words text-slate-200">
                          {invitation.targetRole}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-slate-400">Status</dt>
                        <dd className="text-slate-200">Pending</dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-slate-400">Created</dt>
                        <dd className="text-slate-200">
                          {formatAdminTimestamp(invitation.createdAt)}
                        </dd>
                      </div>
                      <div className="min-w-0">
                        <dt className="text-slate-400">Expires</dt>
                        <dd className="text-slate-200">
                          {formatAdminTimestamp(invitation.expiresAt)}
                        </dd>
                      </div>
                    </dl>
                    <p className="mt-2 text-xs text-slate-400">
                      This list only contains invitations the API still reports as
                      pending; an accepted, revoked or expired invitation is not
                      shown here.
                    </p>
                    <div className="mt-3">
                      <RevokeOwnerInvitationForm
                        organizationId={organization.id}
                        invitationId={invitation.id}
                      />
                    </div>
                  </div>
                ))}
              </div>
            ) : null}
            <div className="mt-5 space-y-3 border-t border-slate-800 pt-5">
              <p className="text-sm text-slate-400">
                Gymtrack shows the invitation link right after you issue it, and
                it expires on its own. The link is not emailed, and Gymtrack
                cannot recover the raw link after you leave this page — copy it
                before you go.
              </p>
              <OwnerInvitationForm
                organizationId={organization.id}
                hasActiveOwner={hasActiveOwner}
                hasPendingInvitation={invitations.length > 0}
                organizationIsProvisioning={status === "provisioning"}
              />
            </div>
          </section>
        </aside>
      </div>
    </section>
  );
}
