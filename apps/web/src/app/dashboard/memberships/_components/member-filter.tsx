import Link from "next/link";
import type { CustomerApiRequester } from "@/lib/api/customer-api";
import { memberPageResponseValidator, memberResponseValidator } from "../../members/contracts";
import { membershipFailureMessage } from "../contracts";
import { memberChoiceLabel } from "../navigation";
import { workspaceHref } from "../../_lib/workspace-href";
import { MEMBERSHIP_LINK, MembershipPagination } from "./membership-list";

const SEARCH_LIMIT = 10;
const PATH = "/dashboard/memberships";

interface MemberFilterProps {
  organizationId: string;
  filters: { memberId: string; siteId: string; status: string; memberQ: string; memberOffset: number };
  request: CustomerApiRequester;
}

export async function MemberFilter({ organizationId, filters, request }: MemberFilterProps) {
  return <section aria-labelledby="member-filter-title" className="min-w-60 flex-[2] space-y-3 max-sm:basis-full">
    <h2 className="sr-only" id="member-filter-title">Rechercher un membre</h2>
    {filters.memberId ? <SelectedMember organizationId={organizationId} filters={filters} request={request} /> : null}
    <div className="flex flex-wrap items-end gap-3">
      <label className="flex-1 text-sm font-medium text-foreground" htmlFor="memberQ">Nom ou téléphone
        <input className="mt-1.5 h-11 w-full rounded-lg border border-border bg-background px-3 text-sm text-foreground focus-visible:border-primary focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none" defaultValue={filters.memberQ} id="memberQ" maxLength={100} name="memberQ" placeholder="Rechercher un membre" />
      </label>
    </div>
    {filters.memberQ ? <MemberChoices organizationId={organizationId} filters={filters} request={request} /> : null}
  </section>;
}

async function SelectedMember({ organizationId, filters, request }: MemberFilterProps) {
  const result = await request({
    path: `/members/${filters.memberId}`, organizationId,
    validateResponse: memberResponseValidator(organizationId, filters.memberId),
  });
  return <div className="flex flex-wrap items-center gap-3">
    {result.ok ? <p className="text-sm text-foreground">Sélectionné : {memberChoiceLabel(result.data, result.organization.sites)}</p> :
      <p className="text-sm text-danger-foreground" role="alert">{membershipFailureMessage(result.failure)}</p>}
    <Link className={MEMBERSHIP_LINK} href={workspaceHref(PATH, organizationId, { siteId: filters.siteId, status: filters.status })} prefetch={false}>Retirer le filtre par membre</Link>
  </div>;
}

async function MemberChoices({ organizationId, filters, request }: MemberFilterProps) {
  const query = new URLSearchParams({ q: filters.memberQ, limit: String(SEARCH_LIMIT), offset: String(filters.memberOffset) });
  if (filters.siteId) query.set("siteId", filters.siteId);
  const result = await request({
    path: `/members?${query}`, organizationId,
    validateResponse: memberPageResponseValidator(organizationId, SEARCH_LIMIT, filters.memberOffset),
  });
  if (!result.ok) return <p className="text-sm text-danger-foreground" role="alert">{membershipFailureMessage(result.failure)}</p>;
  const { items, hasMore } = result.data;
  const base = { siteId: filters.siteId, status: filters.status };
  return <div className="space-y-4">
    <p className="text-sm text-muted-foreground">{items.length ? "Choisissez un membre pour filtrer les abonnements." : "Aucun membre ne correspond. Essayez un autre nom ou téléphone."}</p>
    <ul className="space-y-3">{items.map((member) => <li key={member.id}>
      <Link className={MEMBERSHIP_LINK} href={workspaceHref(PATH, organizationId, { ...base, memberId: member.id })} prefetch={false}>
        {memberChoiceLabel(member, result.organization.sites)}{member.status === "inactive" ? " · inactif" : ""}
      </Link>
    </li>)}</ul>
    <MembershipPagination count={items.length} hasMore={hasMore} limit={SEARCH_LIMIT} offset={filters.memberOffset} label="Pages de la recherche de membres"
      href={(memberOffset) => workspaceHref(PATH, organizationId, { ...base, memberId: filters.memberId, memberQ: filters.memberQ, memberOffset })} />
  </div>;
}
