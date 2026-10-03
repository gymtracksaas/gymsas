import Link from "next/link";

import {
  describeAdminOwnerState,
  describeAdminSetupState,
  describeAdminSiteState,
  formatAdminLifecycleStatus,
  loadAdminOrganizationOverviews,
  type AdminOrganizationOverview,
} from "@/lib/api/admin";

/**
 * Organization list (GYM-32, B5/B6).
 *
 * There is no aggregate summary endpoint, so this server component composes
 * the existing `/v1/admin/...` calls for the small Wave-1 dataset.
 *
 * The critical invariant: a failed API call is NEVER rendered as an empty
 * organization list. "Valid empty data" and "API unavailable" are two distinct
 * states, and so is "list loaded, one row's details failed".
 */
export const dynamic = "force-dynamic";

function UnavailableState({ message }: { message: string }) {
  return (
    <section
      role="alert"
      className="rounded-2xl border border-amber-900 bg-slate-900 p-6"
    >
      <h1 className="text-xl font-semibold">Organizations could not be loaded</h1>
      <p className="mt-2 text-slate-300">
        Gymtrack did not return the Admin organization data, so no result is
        being shown. This is not an empty workspace.
      </p>
      <p className="mt-2 text-sm text-slate-400">{message}</p>
      <div className="mt-5 flex flex-wrap items-center gap-4">
        <Link
          href="/admin/organizations"
          className="text-sm font-semibold text-emerald-300 hover:text-emerald-200"
        >
          Retry
        </Link>
      </div>
    </section>
  );
}

function OrganizationRow({ overview }: { overview: AdminOrganizationOverview }) {
  const { organization, sites, readiness, invitations, partialFailureMessage } =
    overview;
  const ownerState =
    readiness && invitations
      ? describeAdminOwnerState(readiness, invitations)
      : null;
  const setupState = readiness ? describeAdminSetupState(readiness) : null;

  return (
    <tr>
      <td className="px-5 py-4">
        <span className="block font-semibold text-white">{organization.name}</span>
        <span className="mt-1 block text-xs text-slate-400">{organization.slug}</span>
        {partialFailureMessage ? (
          <span className="mt-2 block text-xs text-amber-300">
            {partialFailureMessage}
          </span>
        ) : null}
      </td>
      <td className="px-5 py-4">{formatAdminLifecycleStatus(organization.status)}</td>
      <td className="px-5 py-4">
        {sites ? describeAdminSiteState(sites.length) : <Unavailable>Unavailable</Unavailable>}
      </td>
      <td className="max-w-[270px] px-5 py-4 text-slate-300">
        {ownerState ? (
          <>
            {ownerState.label}
            {ownerState.kind === "invitation_pending" ? (
              <span className="mt-1 block text-xs text-slate-400">
                {ownerState.targetEmail}
              </span>
            ) : null}
          </>
        ) : (
          <Unavailable>Unavailable</Unavailable>
        )}
      </td>
      <td className="px-5 py-4">
        {setupState ? (
          <span className={setupState.ready ? "text-emerald-300" : "text-amber-300"}>
            {setupState.label}
          </span>
        ) : (
          <Unavailable>Unavailable</Unavailable>
        )}
      </td>
      <td className="px-5 py-4 text-right">
        <Link
          className="font-semibold text-emerald-300 hover:text-emerald-200"
          href={`/admin/organizations/${encodeURIComponent(organization.id)}`}
        >
          Manage
        </Link>
      </td>
    </tr>
  );
}

function Unavailable({ children }: { children: string }) {
  return <span className="text-slate-500">{children}</span>;
}

export default async function OrganizationsPage() {
  const state = await loadAdminOrganizationOverviews();

  return (
    <section>
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
            Admin overview
          </p>
          <h1 className="mt-2 text-3xl font-semibold">Organizations</h1>
          <p className="mt-2 text-slate-300">
            Review setup progress and continue onboarding from each organization.
          </p>
        </div>
        <Link
          className="rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 hover:bg-emerald-400"
          href="/admin/organizations/new"
        >
          Create organization
        </Link>
      </div>

      {state.kind === "unavailable" ? (
        <div className="mt-8">
          <UnavailableState message={state.message} />
        </div>
      ) : state.overviews.length === 0 ? (
        <div className="mt-8 rounded-2xl border border-slate-800 bg-slate-900 p-8">
          <h2 className="text-xl font-semibold">No organizations yet</h2>
          <p className="mt-2 text-slate-300">
            Gymtrack returned an empty organization list. Create an organization
            to start onboarding a gym.
          </p>
        </div>
      ) : (
        <div className="mt-8 overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <div className="overflow-x-auto">
            <table className="w-full min-w-[760px] text-left text-sm">
              <thead className="bg-slate-800/70 text-xs uppercase tracking-wide text-slate-300">
                <tr>
                  <th className="px-5 py-4 font-semibold" scope="col">
                    Organization
                  </th>
                  <th className="px-5 py-4 font-semibold" scope="col">
                    Lifecycle
                  </th>
                  <th className="px-5 py-4 font-semibold" scope="col">
                    Sites
                  </th>
                  <th className="px-5 py-4 font-semibold" scope="col">
                    Owner
                  </th>
                  <th className="px-5 py-4 font-semibold" scope="col">
                    Setup
                  </th>
                  <th className="px-5 py-4">
                    <span className="sr-only">Open</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-800">
                {state.overviews.map((overview) => (
                  <OrganizationRow
                    key={overview.organization.id}
                    overview={overview}
                  />
                ))}
              </tbody>
            </table>
          </div>
        </div>
      )}
    </section>
  );
}
