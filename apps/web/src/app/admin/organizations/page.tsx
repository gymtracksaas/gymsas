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
 * The page's primary action, matching the directory's empty-state action.
 */
const CREATE_ORGANIZATION_CLASS =
  "inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-emerald-500 px-4 py-2 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-400";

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
      <div className="flex flex-col gap-5 border-b border-slate-800 pb-6 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="h-px w-8 shrink-0 bg-emerald-400" />
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-emerald-400">
              Admin overview
            </p>
          </div>
          <h1 className="mt-3 text-balance text-3xl font-semibold tracking-tight">
            Organizations
          </h1>
          <p className="mt-2 max-w-2xl text-pretty text-[15px] leading-relaxed text-slate-300">
            Review setup progress and continue onboarding from each organization.
          </p>
        </div>
        <Link className={CREATE_ORGANIZATION_CLASS} href="/admin/organizations/new">
          Create organization
        </Link>
      </div>

      <OrganizationDirectory load={load} />
    </section>
  );
}
