import Link from "next/link";
import { ActionLink } from "@/components/actions";
import { MemberFailure, MemberShell } from "./_components/member-state";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { validateMemberPage, validUuid, type MemberPage } from "./contracts";
import { selectedOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;

interface SearchParams {
  organization?: string | string[];
  q?: string | string[];
  siteId?: string | string[];
  status?: string | string[];
  offset?: string | string[];
  created?: string;
}

export default async function MembersPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selection = await selectedOrganization(params.organization, "/dashboard/members");
  if ("failure" in selection) return <MemberFailure failure={selection.failure} />;

  const q = typeof params.q === "string" ? params.q.trim() : "";
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const status = typeof params.status === "string" ? params.status : "";
  const offsetRaw = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetRaw) ? Number(offsetRaw) : -1;
  if ((params.q !== undefined && typeof params.q !== "string") || (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") || (params.offset !== undefined && typeof params.offset !== "string") ||
      q.length > 100 || (siteId && !validUuid(siteId)) || (status && status !== "active" && status !== "inactive") ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) {
    return <MemberFailure failure="validation" />;
  }

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (q) query.set("q", q);
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (status) query.set("status", status);
  const result = await requestCustomerApi<MemberPage>({
    path: `/members?${query.toString()}`,
    organizationId: selection.organizationId,
    validateResponse: validateMemberPage,
    ...(siteId ? {
      authorizeOrganization: (organization) => organization.sites.some(
        (site) => site.isActive && site.id.toLowerCase() === siteId.toLowerCase(),
      ),
    } : {}),
  });
  if (!result.ok) return <MemberFailure failure={result.failure} />;
  const organization = result.organization;
  const readOnly = organization.status !== "active";
  const sites = organization.sites.filter((site) => site.isActive);
  const canCreate = !readOnly && sites.length > 0;
  const next = result.data.hasMore ? `/dashboard/members?organization=${encodeURIComponent(result.organizationId)}&offset=${offset + LIMIT}${q ? `&q=${encodeURIComponent(q)}` : ""}${siteId ? `&siteId=${encodeURIComponent(siteId)}` : ""}${status ? `&status=${status}` : ""}` : null;
  const previous = offset > 0 ? `/dashboard/members?organization=${encodeURIComponent(result.organizationId)}&offset=${Math.max(0, offset - LIMIT)}${q ? `&q=${encodeURIComponent(q)}` : ""}${siteId ? `&siteId=${encodeURIComponent(siteId)}` : ""}${status ? `&status=${status}` : ""}` : null;

  return (
    <MemberShell organizationId={result.organizationId} title="Members">
      <div className="flex flex-wrap items-start justify-between gap-4">
        <p className="max-w-2xl text-sm leading-relaxed text-slate-300">
          {readOnly ? "This organization is read-only. You can still view members allowed by your current access." : "Find and manage gym members in the selected organization."}
        </p>
        {canCreate ? <ActionLink emphasis="primary" href={`/dashboard/members/new?organization=${encodeURIComponent(result.organizationId)}`}>Add member</ActionLink> : null}
      </div>
      {params.created === "1" ? <p className="rounded-lg border border-emerald-800 bg-emerald-950/40 p-4 text-sm text-emerald-100" role="status">Member created successfully.</p> : null}
      {!readOnly && sites.length === 0 ? <p className="rounded-xl border border-slate-800 bg-slate-900 p-4 text-sm text-slate-300">No active site access is available for member creation. Existing members can still be viewed when authorized.</p> : null}
      <form className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-4" method="GET">
        <input name="organization" type="hidden" value={result.organizationId} />
        <label className="text-sm text-slate-200 sm:col-span-2">Search members
          <input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={q} maxLength={100} name="q" />
        </label>
        <label className="text-sm text-slate-200">Site
          <select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={siteId} name="siteId">
            <option value="">All authorized sites</option>
            {sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
          </select>
        </label>
        <label className="text-sm text-slate-200">Status
          <select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={status} name="status">
            <option value="">All statuses</option><option value="active">Active</option><option value="inactive">Inactive</option>
          </select>
        </label>
        <div className="flex items-center gap-3 sm:col-span-4">
          <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" type="submit">Apply filters</button>
          <Link className="text-sm text-emerald-300 underline" href={`/dashboard/members?organization=${encodeURIComponent(result.organizationId)}`}>Clear filters</Link>
        </div>
      </form>
      {result.data.items.length === 0 ? (
        <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6">
          <h2 className="text-lg font-semibold">{q || siteId || status ? "No matching members" : "No members yet"}</h2>
          <p className="mt-2 text-sm text-slate-300">{q || siteId || status ? "Change or clear the filters to see other members." : canCreate ? "Create a member to get started." : "Authorized records will appear here when available."}</p>
        </section>
      ) : (
        <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900">
          <ul className="divide-y divide-slate-800">
            {result.data.items.map((member) => <li className="flex flex-wrap items-center justify-between gap-3 p-4" key={member.id}>
              <div><p className="font-medium">{member.firstName} {member.lastName}</p><p className="mt-1 text-sm text-slate-400">{member.email ?? member.phone ?? "No contact details"} · {member.status}</p></div>
              <Link className="text-sm font-semibold text-emerald-300 underline" href={`/dashboard/members/${encodeURIComponent(member.id)}?organization=${encodeURIComponent(result.organizationId)}`}>View member</Link>
            </li>)}
          </ul>
        </div>
      )}
      <nav aria-label="Member pages" className="flex justify-between">
        {previous ? <Link className="text-emerald-300 underline" href={previous}>Previous page</Link> : <span />}
        <span className="text-sm text-slate-400">Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}</span>
        {next ? <Link className="text-emerald-300 underline" href={next}>Next page</Link> : null}
      </nav>
    </MemberShell>
  );
}
