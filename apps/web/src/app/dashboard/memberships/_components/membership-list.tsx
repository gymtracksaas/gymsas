import Link from "next/link";
import type { MembershipWithRelations } from "../relations";
import { MAX_OFFSET, workspaceHref } from "../navigation";
import { membershipStatusLabel } from "../validity";

export const MEMBERSHIP_LINK = "text-sm font-semibold text-emerald-300 underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-emerald-300";

export function MembershipList({ items, organizationId }: {
  items: MembershipWithRelations[];
  organizationId: string;
}) {
  return <ul className="divide-y divide-slate-800 rounded-2xl border border-slate-800 bg-slate-900">
    {items.map((membership) => <li className="flex flex-wrap items-center justify-between gap-4 p-4" key={membership.id}>
      <div className="min-w-0 space-y-2">
        <p>{membership.member ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/members/${membership.memberId}`, organizationId)}>
          {membership.member.firstName} {membership.member.lastName}
        </Link> : <span className="text-slate-400">Member unavailable</span>}</p>
        <p>{membership.plan ? <Link className={MEMBERSHIP_LINK} href={workspaceHref(`/dashboard/plans/${membership.planId}`, organizationId)}>
          {membership.plan.name}
        </Link> : <span className="text-slate-400">Plan unavailable</span>}</p>
        <p className="text-sm text-slate-300">{membership.startDate} – {membership.endDate} · {membershipStatusLabel(membership.validity.status)}</p>
      </div>
      <Link aria-label={`View membership: ${membership.plan?.name ?? "unavailable plan"}, ${membership.startDate}`} className={MEMBERSHIP_LINK}
        href={workspaceHref(`/dashboard/memberships/${membership.id}`, organizationId)}>View membership</Link>
    </li>)}
  </ul>;
}

export function MembershipPagination({ offset, limit, count, hasMore, href, label = "Membership pages" }: {
  offset: number; limit: number; count: number; hasMore: boolean;
  href: (offset: number) => string; label?: string;
}) {
  return <nav aria-label={label} className="flex flex-wrap justify-between gap-4">
    {offset > 0 ? <Link className={MEMBERSHIP_LINK} href={href(Math.max(0, offset - limit))}>Previous page</Link> : <span />}
    <span className="text-sm text-slate-400">Showing {offset + (count ? 1 : 0)}–{offset + count}</span>
    {hasMore && offset + limit <= MAX_OFFSET ? <Link className={MEMBERSHIP_LINK} href={href(offset + limit)}>Next page</Link> : null}
  </nav>;
}
