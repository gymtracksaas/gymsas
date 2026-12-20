import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";

import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";
import { loadOrganizationDirectory } from "./_components/organization-directory-load.ts";
import {
  EMPTY_ORGANIZATION_DIRECTORY_FILTERS,
  organizationDirectoryHref,
  parseOrganizationDirectoryRequest,
} from "./_components/organization-directory.ts";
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
  "inline-flex min-h-11 shrink-0 items-center justify-center rounded-lg bg-primary px-4 py-2 font-semibold text-primary-foreground transition-colors hover:bg-primary/90 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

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

export default async function OrganizationsPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const request = parseOrganizationDirectoryRequest(await searchParams);
  const filters = request ?? EMPTY_ORGANIZATION_DIRECTORY_FILTERS;
  const load = request
    ? await loadOrganizationDirectory(request)
    : { kind: "unavailable" as const, message: "Invalid directory filters or page. Return to the first page." };
  if (load.kind === "unauthenticated") {
    redirect(load.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  }

  return (
    <section>
      <div className="flex flex-col gap-5 border-b border-border pb-6 sm:flex-row sm:items-end sm:justify-between sm:gap-8">
        <div className="min-w-0">
          <div className="flex items-center gap-3">
            <span aria-hidden="true" className="h-px w-8 shrink-0 bg-primary" />
            <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">
              Admin overview
            </p>
          </div>
          <h1 className="mt-3 text-balance text-3xl font-semibold tracking-tight">
            Organizations
          </h1>
          <p className="mt-2 max-w-2xl text-pretty text-[15px] leading-relaxed text-foreground/80">
            Review setup progress and continue onboarding from each organization.
          </p>
        </div>
        <Link className={CREATE_ORGANIZATION_CLASS} href="/admin/organizations/new" prefetch={false}>
          Create organization
        </Link>
      </div>

      <OrganizationDirectory load={load} filters={filters} retryHref={organizationDirectoryHref({ ...filters, page: request?.page ?? 1 })} />
      {load.kind === "loaded" && (load.page > 1 || load.hasMore) && (
        <nav aria-label="Organization pages" className="mt-6 flex items-center gap-4">
          {load.page > 1 && <Link href={organizationDirectoryHref({ ...filters, page: load.page - 1 })} prefetch={false}>Previous page</Link>}
          <span>Page {load.page}</span>
          {load.hasMore && <Link href={organizationDirectoryHref({ ...filters, page: load.page + 1 })} prefetch={false}>Next page</Link>}
        </nav>
      )}
    </section>
  );
}
