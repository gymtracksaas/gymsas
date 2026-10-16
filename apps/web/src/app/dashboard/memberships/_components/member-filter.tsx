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
  return <section aria-labelledby="member-filter-title" className="space-y-4 rounded-2xl border border-slate-800 bg-slate-900 p-4">
    <h2 className="font-semibold" id="member-filter-title">Find a member</h2>
    {filters.memberId ? <SelectedMember organizationId={organizationId} filters={filters} request={request} /> : null}
    <form className="flex flex-wrap items-end gap-3" method="GET">
      <input name="organization" type="hidden" value={organizationId} />
      <input name="siteId" type="hidden" value={filters.siteId} />
      <input name="status" type="hidden" value={filters.status} />
      <input name="memberId" type="hidden" value={filters.memberId} />
      <label className="flex-1 text-sm text-slate-200" htmlFor="memberQ">Name or phone
        <input className="mt-1.5 w-full rounded-lg border border-slate-700 bg-slate-950 px-3 py-2.5 text-white" defaultValue={filters.memberQ} id="memberQ" maxLength={100} name="memberQ" />
      </label>
      <button className="rounded-lg bg-emerald-500 px-4 py-2.5 font-semibold text-slate-950" type="submit">Find member</button>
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
    {result.ok ? <p className="text-sm text-slate-200">Selected: {memberChoiceLabel(result.data, result.organization.sites)}</p> :
      <p className="text-sm text-rose-200" role="alert">{membershipFailureMessage(result.failure)}</p>}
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
  if (!result.ok) return <p className="text-sm text-rose-200" role="alert">{membershipFailureMessage(result.failure)}</p>;
  const { items, hasMore } = result.data;
  const base = { siteId: filters.siteId, status: filters.status };
  return <div className="space-y-4">
    <p className="text-sm text-slate-300">{items.length ? "Choose a member to filter memberships." : "No matching members. Try another name or phone."}</p>
    <ul className="space-y-3">{items.map((member) => <li key={member.id}>
      <Link className={MEMBERSHIP_LINK} href={workspaceHref(PATH, organizationId, { ...base, memberId: member.id })}>
        {memberChoiceLabel(member, result.organization.sites)}{member.status === "inactive" ? " · inactive" : ""}
      </Link>
    </li>)}</ul>
    <MembershipPagination count={items.length} hasMore={hasMore} limit={SEARCH_LIMIT} offset={filters.memberOffset} label="Member search pages"
      href={(memberOffset) => workspaceHref(PATH, organizationId, { ...base, memberId: filters.memberId, memberQ: filters.memberQ, memberOffset })} />
  </div>;
}
