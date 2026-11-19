import Link from "next/link";
import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { memberPageResponseValidator, memberResponseValidator } from "../../members/contracts";
import { membershipFailureMessage } from "../contracts";
import { memberChoiceLabel, workspaceHref } from "../navigation";
import { MEMBERSHIP_LINK, MembershipPagination } from "./membership-list";

const SEARCH_LIMIT = 10;
const PATH = "/dashboard/memberships";

interface MemberFilterProps {
  organizationId: string;
  filters: { memberId: string; siteId: string; status: string; memberQ: string; memberOffset: number };
  request: CustomerApiRequester;
}

export async function MemberFilter({ organizationId, filters, request }: MemberFilterProps) {
  return <section aria-labelledby="member-filter-title" className="space-y-4 rounded-2xl border border-border bg-card p-5">
    <h2 className="font-semibold" id="member-filter-title">Find a member</h2>
    {filters.memberId ? <SelectedMember organizationId={organizationId} filters={filters} request={request} /> : null}
    <form className="flex flex-wrap items-end gap-3" method="GET">
      <input name="organization" type="hidden" value={organizationId} />
      <input name="siteId" type="hidden" value={filters.siteId} />
      <input name="status" type="hidden" value={filters.status} />
      <input name="memberId" type="hidden" value={filters.memberId} />
      <label className="flex-1 text-sm font-medium text-foreground" htmlFor="memberQ">Name or phone
        <input className="mt-1.5 h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-emerald-300 focus-visible:ring-3 focus-visible:ring-emerald-300/50 focus-visible:outline-none" defaultValue={filters.memberQ} id="memberQ" maxLength={100} name="memberQ" />
      </label>
      <button className="inline-flex h-11 items-center rounded-lg bg-emerald-500 px-4 font-semibold text-slate-950 transition-colors hover:bg-emerald-400 focus-visible:ring-2 focus-visible:ring-emerald-300 focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none" type="submit">Find member</button>
    </form>
    {filters.memberQ ? <MemberChoices organizationId={organizationId} filters={filters} request={request} /> : null}
  </section>;
}

async function SelectedMember({ organizationId, filters, request }: MemberFilterProps) {
  const result = await request({
    path: `/members/${filters.memberId}`, organizationId,
    validateResponse: memberResponseValidator(organizationId, filters.memberId),
  });
  return <div className="flex flex-wrap items-center gap-3">
    {result.ok ? <p className="text-sm text-foreground">Selected: {memberChoiceLabel(result.data, result.organization.sites)}</p> :
      <p className="text-sm text-rose-300" role="alert">{membershipFailureMessage(result.failure)}</p>}
    <Link className={MEMBERSHIP_LINK} href={workspaceHref(PATH, organizationId, { siteId: filters.siteId, status: filters.status })}>Clear member filter</Link>
  </div>;
}

async function MemberChoices({ organizationId, filters, request }: MemberFilterProps) {
  const query = new URLSearchParams({ q: filters.memberQ, limit: String(SEARCH_LIMIT), offset: String(filters.memberOffset) });
  if (filters.siteId) query.set("siteId", filters.siteId);
  const result = await request({
    path: `/members?${query}`, organizationId,
    validateResponse: memberPageResponseValidator(organizationId, SEARCH_LIMIT, filters.memberOffset),
  });
  if (!result.ok) return <p className="text-sm text-rose-300" role="alert">{membershipFailureMessage(result.failure)}</p>;
  const { items, hasMore } = result.data;
  const base = { siteId: filters.siteId, status: filters.status };
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">{items.length ? "Choose a member to filter memberships." : "No matching members. Try another name or phone."}</p>
    <ul className="space-y-3">{items.map((member) => <li key={member.id}>
      <Link className={MEMBERSHIP_LINK} href={workspaceHref(PATH, organizationId, { ...base, memberId: member.id })}>
        {memberChoiceLabel(member, result.organization.sites)}{member.status === "inactive" ? " · inactive" : ""}
      </Link>
    </li>)}</ul>
    <MembershipPagination appearance="workspace" count={items.length} hasMore={hasMore} limit={SEARCH_LIMIT} offset={filters.memberOffset} label="Member search pages"
      href={(memberOffset) => workspaceHref(PATH, organizationId, { ...base, memberId: filters.memberId, memberQ: filters.memberQ, memberOffset })} />
  </div>;
}
