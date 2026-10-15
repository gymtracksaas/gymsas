import Link from "next/link";
import { ActionLink } from "@/components/actions";
import { requestCustomerApi } from "@/lib/api/customer-api";
import { MembershipFailure, MembershipShell } from "./_components/membership-state";
import { canDisplayMembershipSite, validateMembershipPage, validUuid, type Membership, type Page, MEMBERSHIP_STATUSES } from "./contracts";
import { selectedOrganization } from "./workspace";

export const dynamic = "force-dynamic";
const LIMIT = 25;

interface SearchParams {
  organization?: string | string[];
  siteId?: string | string[];
  memberId?: string | string[];
  status?: string | string[];
  offset?: string | string[];
}

export default async function MembershipsPage({ searchParams }: { searchParams: Promise<SearchParams> }) {
  const params = await searchParams;
  const selected = await selectedOrganization(params.organization, "/dashboard/memberships");
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  const siteId = typeof params.siteId === "string" ? params.siteId : "";
  const memberId = typeof params.memberId === "string" ? params.memberId : "";
  const status = typeof params.status === "string" ? params.status : "";
  const offsetText = typeof params.offset === "string" ? params.offset : "0";
  const offset = /^\d+$/.test(offsetText) ? Number(offsetText) : -1;
  if (typeof organizationId !== "string" || !validUuid(organizationId) ||
      (params.siteId !== undefined && typeof params.siteId !== "string") ||
      (params.memberId !== undefined && typeof params.memberId !== "string") ||
      (params.status !== undefined && typeof params.status !== "string") ||
      (params.offset !== undefined && typeof params.offset !== "string") ||
      (siteId && !validUuid(siteId)) || (memberId && !validUuid(memberId)) || (status && !MEMBERSHIP_STATUSES.includes(status as typeof MEMBERSHIP_STATUSES[number])) ||
      !Number.isSafeInteger(offset) || offset < 0 || offset > 100000) return <MembershipFailure failure="validation" />;

  const query = new URLSearchParams({ limit: String(LIMIT), offset: String(offset) });
  if (siteId) query.set("siteId", siteId.toLowerCase());
  if (memberId) query.set("memberId", memberId.toLowerCase());
  if (status) query.set("status", status);
  const result = await requestCustomerApi<Page<Membership>>({
    path: `/memberships?${query.toString()}`,
    organizationId,
    validateResponse: (value) => validateMembershipPage(value, { limit: LIMIT, offset }),
    ...(siteId ? { authorizeOrganization: (organization) => organization.status === "suspended" && organization.role === "manager" || organization.sites.some((site) => site.id.toLowerCase() === siteId.toLowerCase()) } : {}),
  });
  if (!result.ok) return <MembershipFailure failure={result.failure} />;
  const { organization } = result;
  if (result.data.items.some((membership) => membership.organizationId.toLowerCase() !== result.organizationId ||
      (organization.role === "manager" && !canDisplayMembershipSite(organization, membership.siteId)))) {
    return <MembershipFailure failure="contract-error" />;
  }
  const canWrite = organization.status === "active" && organization.sites.length > 0;
  const sites = organization.sites;
  const href = (pageOffset: number) => {
    const params = new URLSearchParams({ organization: result.organizationId, offset: String(pageOffset) });
    if (siteId) params.set("siteId", siteId);
    if (memberId) params.set("memberId", memberId.toLowerCase());
    if (status) params.set("status", status);
    return `/dashboard/memberships?${params.toString()}`;
  };
  return <MembershipShell organizationId={result.organizationId} title="Memberships">
    <div className="flex flex-wrap items-start justify-between gap-4"><p className="max-w-2xl text-sm leading-relaxed text-slate-300">{organization.status === "active" ? "Review persisted memberships and manage records at sites you can access." : "This organization is read-only. Historical memberships remain visible where your access permits."}</p>
      {canWrite ? <ActionLink emphasis="primary" href={`/dashboard/memberships/new?organization=${encodeURIComponent(result.organizationId)}`}>Add membership</ActionLink> : null}</div>
    <form className="grid gap-3 rounded-2xl border border-slate-800 bg-slate-900 p-4 sm:grid-cols-[1fr_1fr_1fr_auto_auto] sm:items-end" method="GET">
      <input name="organization" type="hidden" value={result.organizationId} />
      <label className="text-sm text-slate-200" htmlFor="siteId">Site<select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={siteId} id="siteId" name="siteId"><option value="">All authorized sites</option>{sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}</select></label>
      <label className="text-sm text-slate-200" htmlFor="memberId">Member ID<input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={memberId} id="memberId" name="memberId" placeholder="Filter by member UUID" /></label>
      <label className="text-sm text-slate-200" htmlFor="status">Status<select className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={status} id="status" name="status"><option value="">All statuses</option>{MEMBERSHIP_STATUSES.map((value) => <option key={value} value={value}>{value[0].toUpperCase() + value.slice(1)}</option>)}</select></label>
      <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-300" type="submit">Apply</button>
      <Link className="text-sm text-emerald-300 underline" href={`/dashboard/memberships?organization=${encodeURIComponent(result.organizationId)}`}>Clear</Link>
    </form>
    {organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">Membership changes are unavailable while this organization is in the {organization.status} state.</p> : null}
    {result.data.items.length === 0 ? <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6"><h2 className="text-lg font-semibold">{status || siteId || memberId ? "No matching memberships" : "No memberships yet"}</h2><p className="mt-2 text-sm text-slate-300">{canWrite ? "Create a membership for an active member and plan." : "Authorized records will appear here when available."}</p></section> :
      <div className="overflow-hidden rounded-2xl border border-slate-800 bg-slate-900"><ul className="divide-y divide-slate-800">{result.data.items.map((membership) => <li className="flex flex-wrap items-center justify-between gap-3 p-4" key={membership.id}><div><p className="font-medium">Membership · {membership.status}</p><p className="mt-1 text-sm text-slate-400">{membership.startDate} – {membership.endDate} · Member {membership.memberId.slice(0, 8)} · Plan {membership.planId.slice(0, 8)}</p></div><Link className="text-sm font-semibold text-emerald-300 underline" href={`/dashboard/memberships/${encodeURIComponent(membership.id)}?organization=${encodeURIComponent(result.organizationId)}`}>View membership</Link></li>)}</ul></div>}
    <nav aria-label="Membership pages" className="flex justify-between">{offset > 0 ? <Link className="text-emerald-300 underline" href={href(Math.max(0, offset - LIMIT))}>Previous page</Link> : <span />}<span className="text-sm text-slate-400">Showing {offset + (result.data.items.length ? 1 : 0)}–{offset + result.data.items.length}</span>{result.data.hasMore ? <Link className="text-emerald-300 underline" href={href(offset + LIMIT)}>Next page</Link> : null}</nav>
  </MembershipShell>;
}
