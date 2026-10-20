import Link from "next/link";
import { Suspense } from "react";
import { ActionLink } from "@/components/actions";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { MembershipFailure, MembershipShell } from "./_components/membership-state";
import { MembershipList, MembershipPagination } from "./_components/membership-list";
import { MemberFilter } from "./_components/member-filter";
import { canCreateMembership, canDisplayMembershipSite, canFilterMembershipsByMember, canReadMemberships, MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE } from "./contracts";
import { EFFECTIVE_MEMBERSHIP_STATUSES, membershipStatusLabel } from "./validity";
import { membershipRelationsPageValidator } from "./relations";
import { membershipFilters, MEMBERSHIP_PAGE_SIZE, workspaceHref, type SearchValues } from "./navigation";
import { selectedOrganization, membershipRefusalMessage } from "./workspace";

export const dynamic = "force-dynamic";
const PATH = "/dashboard/memberships";

export default async function MembershipsPage({ searchParams }: { searchParams: Promise<SearchValues> }) {
  const params = await searchParams;
  const selected = await selectedOrganization(params.organization, PATH);
  if ("failure" in selected) return <MembershipFailure failure={selected.failure} />;
  const organizationId = selected.organizationId;
  if (typeof organizationId !== "string") return <MembershipFailure failure="validation" />;
  let filters: ReturnType<typeof membershipFilters>;
  try { filters = membershipFilters(params); }
  catch { return <MembershipFailure failure="validation" />; }
  const { siteId, memberId, status, offset } = filters;
  const query = new URLSearchParams({ limit: String(MEMBERSHIP_PAGE_SIZE), offset: String(offset), include: "relations" });
  if (siteId) query.set("siteId", siteId);
  if (memberId) query.set("memberId", memberId);
  if (status) query.set("effectiveStatus", status);
  const request = createCustomerApiRequester();
  const result = await request({
    path: `/memberships?${query}`, organizationId,
    validateResponse: membershipRelationsPageValidator(organizationId, { limit: MEMBERSHIP_PAGE_SIZE, ...filters }),
    // The list is a Membership read: a role without the memberships.read grant
    // is refused before the request leaves the browser, exactly as the API
    // would refuse it. The predicate itself is the one the rule is tested
    // with, so the page and its check cannot drift apart.
    authorizeOrganization: canReadMemberships,
  });
  if (!result.ok) {
    // A read that names a member is refused for the member read, so the
    // refusal names it: the request itself states that it filters by member.
    return <MembershipFailure failure={result.failure} message={await membershipRefusalMessage(result.failure, organizationId, "read", { memberFiltered: Boolean(filters.memberId) })} />;
  }
  const { organization, data } = result;
  if (organization.role !== "owner" && data.items.some((item) => !canDisplayMembershipSite(organization, item.siteId))) {
    return <MembershipFailure failure="contract-error" />;
  }
  // A custom role's Membership writes need their own grants (GYM-92), so the
  // control is offered only with the live create capability.
  const canWrite = canCreateMembership(organization);
  const canFilterByMember = canFilterMembershipsByMember(organization);
  return <MembershipShell organizationId={organizationId} title="Memberships">
    <div className="flex flex-wrap items-start justify-between gap-4">
      <p className="max-w-2xl text-sm leading-relaxed text-slate-300">Find a member and review their memberships, plans and dates.</p>
      {canWrite ? <ActionLink emphasis="primary" href={workspaceHref(`${PATH}/new`, organizationId)}>Add membership</ActionLink> : null}
    </div>
    <ListFilters organization={organization} filters={filters} />
    <Suspense fallback={<p role="status">Loading member search…</p>}>
      {canFilterByMember ? <MemberFilter organizationId={organizationId} filters={filters} request={request} /> :
        <p className="rounded-2xl border border-slate-800 bg-slate-900 p-4 text-sm text-slate-300">{MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE}</p>}
    </Suspense>
    {organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">Membership changes are unavailable while this organization is in the {organization.status} state.</p> : null}
    {data.items.length ? <MembershipList items={data.items} organizationId={organizationId} /> :
      <section className="rounded-2xl border border-slate-800 bg-slate-900 p-6"><h2 className="text-lg font-semibold">{status || siteId || memberId ? "No matching memberships" : "No memberships yet"}</h2><p className="mt-2 text-sm text-slate-300">Authorized memberships will appear here when available.</p></section>}
    <MembershipPagination count={data.items.length} hasMore={data.hasMore} limit={MEMBERSHIP_PAGE_SIZE} offset={offset}
      href={(nextOffset) => workspaceHref(PATH, organizationId, { ...filters, offset: nextOffset })} />
  </MembershipShell>;
}
function ListFilters({ organization, filters }: { organization: MeContextOrganization; filters: ReturnType<typeof membershipFilters> }) {
  return <form className="flex flex-wrap items-end gap-4" method="GET">
    <input name="organization" type="hidden" value={organization.id} />
    <input name="memberId" type="hidden" value={filters.memberId} />
    <label className="text-sm text-slate-200" htmlFor="siteId">Site
      <select className="mt-1.5 block rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5" defaultValue={filters.siteId} id="siteId" name="siteId">
        <option value="">All authorized sites</option>
        {organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
      </select>
    </label>
    <label className="text-sm text-slate-200" htmlFor="status">Current status
      <select className="mt-1.5 block rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5" defaultValue={filters.status} id="status" name="status">
        <option value="">All statuses</option>
        {EFFECTIVE_MEMBERSHIP_STATUSES.map((value) => <option key={value} value={value}>{membershipStatusLabel(value)}</option>)}
      </select>
    </label>
    <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950" type="submit">Apply</button>
    <Link className="text-sm text-emerald-300 underline" href={workspaceHref(PATH, organization.id)}>Clear filters</Link>
  </form>;
}
