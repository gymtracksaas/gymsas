import Link from "next/link";

import { requestCustomerApi } from "@/lib/api/customer-api";
import { StaffFailure, StaffShell } from "./_components/staff-state";
import { staffPageResponseValidator, staffStateLabel, type StaffPage } from "./contracts";
import { selectedStaffOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;

interface SearchParams {
  organization?: string | string[];
  offset?: string | string[];
}

export default async function StaffPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await selectedStaffOrganization(params.organization, "/dashboard/staff");
  if ("failure" in selection) return <StaffFailure failure={selection.failure} />;
  if (typeof selection.organizationId !== "string") return <StaffFailure failure="validation" />;

  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.offset !== undefined && typeof params.offset !== "string") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    return <StaffFailure failure="validation" />;
  }

  const result = await requestCustomerApi<StaffPage>({
    path: `/staff?limit=${LIMIT}&offset=${offset}`,
    organizationId: selection.organizationId,
    validateResponse: staffPageResponseValidator(selection.organizationId, LIMIT, offset),
  });
  if (!result.ok) return <StaffFailure failure={result.failure} />;

  const readOnly = result.organization.status !== "active";
  const next = result.data.hasMore
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}`
    : null;
  const previous = offset > 0
    ? `/dashboard/staff?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}`
    : null;

  return (
    <StaffShell organizationId={result.organizationId} title="Staff">
      <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
        {readOnly
          ? "This organization is read-only. Staff access cannot change while it is inactive."
          : "Owner controls for staff access. Deactivating a staff member revokes access to this gym immediately; history is kept."}
      </p>
      {result.data.items.length === 0 ? (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="text-lg font-semibold">No staff yet</h2>
          <p className="mt-2 text-sm text-slate-300">Staff accounts will appear here once they exist.</p>
        </section>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <ul className="divide-y divide-slate-800">
            {result.data.items.map((staff) => (
              <li className="flex flex-wrap items-center justify-between gap-3 p-4" key={staff.id}>
                <div className="min-w-0">
                  <p className="font-medium">
                    {staff.role === "owner" ? "Owner account" : "Manager account"}
                  </p>
                  <p className="mt-1 break-all text-sm text-slate-400">
                    Account {staff.authUserId} · {staffStateLabel(staff)} ·{" "}
                    {staff.siteIds.length === 0 ? "No site access" : `${staff.siteIds.length} site(s)`}
                  </p>
                </div>
                <Link
                  className="text-sm font-semibold text-emerald-300 underline"
                  href={`/dashboard/staff/${encodeURIComponent(staff.id)}?organization=${encodeURIComponent(result.organizationId)}`}
                >
                  View staff
                </Link>
              </li>
            ))}
          </ul>
        </div>
      )}
      <nav aria-label="Staff pages" className="flex justify-between">
        {previous ? <Link className="text-emerald-300 underline" href={previous}>Previous page</Link> : <span />}
        <span className="text-sm text-slate-400">Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}</span>
        {next ? <Link className="text-emerald-300 underline" href={next}>Next page</Link> : null}
      </nav>
    </StaffShell>
  );
}
