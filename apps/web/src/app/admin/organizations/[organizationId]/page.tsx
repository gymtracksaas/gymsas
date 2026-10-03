import Link from "next/link";
import { notFound } from "next/navigation";

import {
  adminLifecycleCommands,
  canRequestAdminActivation,
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  formatAdminLifecycleStatus,
  formatAdminTimestamp,
  loadAdminOrganizationWorkspace,
  type OrganizationStatus,
} from "@/lib/api/admin";
import {
  CreateSiteForm,
  LifecycleCommandForm,
  OwnerInvitationForm,
  RevokeOwnerInvitationForm,
  UpdateOrganizationForm,
  UpdateSiteForm,
} from "@/app/admin/admin-forms";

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
  const state = await loadAdminOrganizationWorkspace(organizationId);

  if (state.kind === "not_found") notFound();
  if (state.kind === "unavailable") {
    return <UnavailableState message={state.message} />;
  }

  const { organization, sites, readiness, invitations } = state.workspace;
  const setupState = describeAdminSetupState(readiness);
  const ownerState = describeAdminOwnerState(readiness, invitations);
  const hasActiveOwner = readiness.activeOwnerCount > 0;
  const status = organization.status as OrganizationStatus;
  const commands = adminLifecycleCommands(status);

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
            {formatAdminLifecycleStatus(status)}
          </p>
        </div>
      </div>

      <div className="mt-8 grid gap-6 xl:grid-cols-[minmax(0,1.4fr)_minmax(300px,0.8fr)]">
        <div className="space-y-6">
          <section
            aria-labelledby="org-details-heading"
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6"
          >
            <h2 id="org-details-heading" className="text-xl font-semibold">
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
            aria-labelledby="sites-heading"
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6"
          >
            <h2 id="sites-heading" className="text-xl font-semibold">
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

        <aside className="space-y-6">
          <section
            aria-labelledby="readiness-heading"
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6"
          >
            <div className="flex items-center justify-between gap-3">
              <h2 id="readiness-heading" className="text-xl font-semibold">
                Setup readiness
              </h2>
              <span
                className={
                  setupState.ready
                    ? "rounded-full bg-emerald-950 px-3 py-1 text-xs font-semibold text-emerald-300"
                    : "rounded-full bg-amber-950 px-3 py-1 text-xs font-semibold text-amber-300"
                }
              >
                {setupState.ready ? "Ready" : "Needs setup"}
              </span>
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
                  Suspending keeps the organization&apos;s data and Owner
                  membership; it only closes access.
                </p>
              ) : null}
            </div>
          </section>

          <section
            aria-labelledby="owner-heading"
            className="rounded-2xl border border-slate-800 bg-slate-900 p-6"
          >
            <h2 id="owner-heading" className="text-xl font-semibold">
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
                    <p className="font-medium">{invitation.targetEmail}</p>
                    <p className="mt-1 text-xs text-slate-400">
                      Expires {formatAdminTimestamp(invitation.expiresAt)}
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
            <div className="mt-5 border-t border-slate-800 pt-5">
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
