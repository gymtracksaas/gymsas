import Link from "next/link";
import { Suspense } from "react";
import { ActionLink } from "@/components/actions";
import { Button } from "@/components/ui/button";
import { createCustomerApiRequester } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { DASHBOARD_EYEBROW } from "@/lib/ui/staff-shell";
import { MemberSearchCardSkeleton } from "@/app/dashboard/_components/loading-skeletons";
import { WorkspaceShell } from "../_components/workspace-shell";
import { MembershipFailure } from "./_components/membership-state";
import { MembershipList, MembershipPagination } from "./_components/membership-list";
import { MemberFilter } from "./_components/member-filter";
import { canFilterBySite } from "../members/contracts";
import { canCreateMembership, canDisplayMembershipSite, canFilterMembershipsByMember, canReadMemberships, MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE } from "./contracts";
import { EFFECTIVE_MEMBERSHIP_STATUSES, membershipStatusLabel } from "./validity";
import { membershipRelationsPageValidator } from "./relations";
import { membershipFilters, MEMBERSHIP_PAGE_SIZE, workspaceHref, type SearchValues } from "./navigation";
import { selectedOrganization, membershipRefusalMessage } from "./workspace";

export const dynamic = "force-dynamic";
const PATH = "/dashboard/memberships";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-semibold text-emerald-300 transition-colors hover:text-emerald-200 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const SELECT_CLASS =
  "mt-1.5 block h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-emerald-300 focus-visible:ring-3 focus-visible:ring-emerald-300/50 focus-visible:outline-none";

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
  return <WorkspaceShell organization={organization} trail={[{ label: "Memberships" }]}>
    <section aria-labelledby="memberships-heading" className="flex flex-col gap-3">
      <p className="text-xs font-semibold tracking-[0.2em] text-emerald-400 uppercase">
        {DASHBOARD_EYEBROW}
      </p>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-col gap-2">
          <h1 className="text-3xl font-semibold tracking-tight break-words sm:text-4xl" id="memberships-heading">Memberships</h1>
          <p className="max-w-3xl text-[15px] leading-relaxed text-muted-foreground">Find a member and review their memberships, plans and dates.</p>
        </div>
        {canWrite ? <ActionLink emphasis="primary" href={workspaceHref(`${PATH}/new`, organizationId)}>Add membership</ActionLink> : null}
      </div>
    </section>
    <ListFilters organization={organization} filters={filters} />
    <Suspense fallback={<MemberSearchCardSkeleton />}>
      {canFilterByMember ? <MemberFilter organizationId={organizationId} filters={filters} request={request} /> :
        <p className="rounded-2xl border border-border bg-card p-4 text-sm text-muted-foreground">{MEMBERSHIP_MEMBER_FILTER_UNAVAILABLE}</p>}
    </Suspense>
    {organization.status !== "active" ? <p className="rounded-lg border border-amber-800 bg-amber-950/40 p-4 text-sm text-amber-100">Membership changes are unavailable while this organization is in the {organization.status} state.</p> : null}
    {data.items.length ? <MembershipList appearance="workspace" items={data.items} organizationId={organizationId} /> :
      <section className="rounded-2xl border border-border bg-card p-6"><h2 className="text-lg font-semibold">{status || siteId || memberId ? "No matching memberships" : "No memberships yet"}</h2><p className="mt-2 text-sm text-muted-foreground">Authorized memberships will appear here when available.</p></section>}
    <MembershipPagination appearance="workspace" count={data.items.length} hasMore={data.hasMore} limit={MEMBERSHIP_PAGE_SIZE} offset={offset}
      href={(nextOffset) => workspaceHref(PATH, organizationId, { ...filters, offset: nextOffset })} />
  </WorkspaceShell>;
}
function ListFilters({ organization, filters }: { organization: MeContextOrganization; filters: ReturnType<typeof membershipFilters> }) {
  return <form className="flex flex-wrap items-end gap-4 rounded-2xl border border-border bg-card p-5" method="GET">
    <input name="organization" type="hidden" value={organization.id} />
    <input name="memberId" type="hidden" value={filters.memberId} />
    {canFilterBySite(organization) ? (
      <label className="w-full text-sm font-medium text-foreground sm:w-auto" htmlFor="siteId">Site
        <select className={SELECT_CLASS} defaultValue={filters.siteId} id="siteId" name="siteId">
          <option value="">All authorized sites</option>
          {organization.sites.map((site) => <option key={site.id} value={site.id}>{site.name}</option>)}
        </select>
      </label>
    ) : (
      <p className="w-full text-sm text-muted-foreground sm:w-auto">No site choices are available in this context. Authorized records remain visible.</p>
    )}
    <label className="w-full text-sm font-medium text-foreground sm:w-auto" htmlFor="status">Current status
      <select className={SELECT_CLASS} defaultValue={filters.status} id="status" name="status">
        <option value="">All statuses</option>
        {EFFECTIVE_MEMBERSHIP_STATUSES.map((value) => <option key={value} value={value}>{membershipStatusLabel(value)}</option>)}
      </select>
    </label>
    <Button className="h-11 bg-emerald-500 px-4 text-slate-950 hover:bg-emerald-400 focus-visible:ring-emerald-300" type="submit">Apply</Button>
    <Link className={LINK_CLASS} href={workspaceHref(PATH, organization.id)}>Clear filters</Link>
  </form>;
}
