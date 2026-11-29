import Link from "next/link";
import type { ReactNode } from "react";
import type { MembershipWithRelations } from "../relations";
import { MAX_OFFSET, workspaceHref } from "../navigation";
import { membershipStatusLabel } from "../validity";

export const MEMBERSHIP_LINK = "text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

const WORKSPACE_LINK = "inline-flex min-h-11 items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

export function MembershipList({ items, organizationId, appearance = "legacy", rowAction }: {
  items: MembershipWithRelations[];
  organizationId: string;
  appearance?: "legacy" | "workspace";
  rowAction?: (membership: MembershipWithRelations) => ReactNode;
}) {
  const workspace = appearance === "workspace";
  const linkClass = workspace ? WORKSPACE_LINK : MEMBERSHIP_LINK;
  return <ul className={workspace ? "divide-y divide-border rounded-2xl border border-border bg-card" : "divide-y divide-border rounded-2xl border border-border bg-card"}>
    {items.map((membership) => <li className={workspace ? "flex flex-wrap items-center justify-between gap-4 px-5 py-4" : "flex flex-wrap items-center justify-between gap-4 p-4"} key={membership.id}>
      <div className="min-w-0 space-y-2">
        <p>{membership.member ? <Link className={linkClass} href={workspaceHref(`/dashboard/members/${membership.memberId}`, organizationId)} prefetch={false}>
          {membership.member.firstName} {membership.member.lastName}
        </Link> : <span className={workspace ? "text-muted-foreground" : "text-muted-foreground"}>Member unavailable</span>}</p>
        <p>{membership.plan ? <Link className={linkClass} href={workspaceHref(`/dashboard/plans/${membership.planId}`, organizationId)} prefetch={false}>
          {membership.plan.name}
        </Link> : <span className={workspace ? "text-muted-foreground" : "text-muted-foreground"}>Plan unavailable</span>}</p>
        <p className={workspace ? "text-sm text-muted-foreground" : "text-sm text-foreground/80"}>{membership.startDate} – {membership.endDate} · {membershipStatusLabel(membership.validity.status)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {rowAction?.(membership)}
        <Link aria-label={`View membership: ${membership.plan?.name ?? "unavailable plan"}, ${membership.startDate}`} className={linkClass}
          href={workspaceHref(`/dashboard/memberships/${membership.id}`, organizationId)} prefetch={false}>View membership</Link>
      </div>
    </li>)}
  </ul>;
}

export function MembershipPagination({ offset, limit, count, hasMore, href, label = "Membership pages", appearance = "legacy" }: {
  offset: number; limit: number; count: number; hasMore: boolean;
  href: (offset: number) => string; label?: string; appearance?: "legacy" | "workspace";
}) {
  const workspace = appearance === "workspace";
  const linkClass = workspace ? WORKSPACE_LINK : MEMBERSHIP_LINK;
  return <nav aria-label={label} className="flex flex-wrap justify-between gap-4">
    {offset > 0 ? <Link className={linkClass} href={href(Math.max(0, offset - limit))} prefetch={false}>Previous page</Link> : <span />}
    <span className={workspace ? "text-sm text-muted-foreground" : "text-sm text-muted-foreground"}>Showing {offset + (count ? 1 : 0)}–{offset + count}</span>
    {hasMore && offset + limit <= MAX_OFFSET ? <Link className={linkClass} href={href(offset + limit)} prefetch={false}>Next page</Link> : null}
  </nav>;
}
