import type { Metadata } from "next";
import Link from "next/link";

import { loadOrganizationDirectory } from "./_components/organization-directory-load.ts";
import { OrganizationDirectory } from "./_components/organization-directory-table";

/**
 * Relative title, so the Admin layout's template supplies the
 * `· Platform Admin` suffix. The detail page deliberately has no title of its
 * own: the organization name is data, not a constant, and naming it would mean
 * resolving the workspace twice.
 */
export const metadata: Metadata = {
  title: "Organizations",
};

/**
 * Organization list (GYM-32).
 *
 * The server render's whole job is to resolve the load through the canonical
 * Admin API and hand the outcome to the table as data. It holds no branch
 * between "unavailable" and "empty": `loadOrganizationDirectory()` and then
 * `resolveOrganizationDirectory()` own that distinction, which is why the
 * outage copy can never be swapped for the empty-workspace copy.
 */
export const dynamic = "force-dynamic";

export default async function OrganizationsPage() {
  const load = await loadOrganizationDirectory();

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

      <OrganizationDirectory load={load} />
    </section>
  );
}