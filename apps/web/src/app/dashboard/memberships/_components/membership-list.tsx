import { Pagination } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import Link from "next/link";
import type { ReactNode } from "react";
import type { MembershipWithRelations } from "../relations";
import { MAX_OFFSET, workspaceHref } from "../navigation";
import { formatSiteDate } from "@/lib/format";
import { membershipStatusLabel } from "../status-label";

export const MEMBERSHIP_LINK = "text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export function MembershipList({ items, organizationId, rowAction }: {
  items: MembershipWithRelations[];
  organizationId: string;
  rowAction?: (membership: MembershipWithRelations) => ReactNode;
}) {
  return <ul className="divide-y divide-border rounded-2xl border border-border bg-card">
    {items.map((membership) => <li className="flex flex-wrap items-center justify-between gap-4 px-5 py-4" key={membership.id}>
      <div className="min-w-0 space-y-2">
        <p>{membership.member ? <Link className={workspaceLinkClass} href={workspaceHref(`/dashboard/members/${membership.memberId}`, organizationId)} prefetch={false}>
          {membership.member.firstName} {membership.member.lastName}
        </Link> : <span className="text-muted-foreground">Membre indisponible</span>}</p>
        <p>{membership.plan ? <Link className={workspaceLinkClass} href={workspaceHref(`/dashboard/plans/${membership.planId}`, organizationId)} prefetch={false}>
          {membership.plan.name}
        </Link> : <span className="text-muted-foreground">Formule indisponible</span>}</p>
        <p className="text-sm text-muted-foreground tabular-nums">{formatSiteDate(membership.startDate)} – {formatSiteDate(membership.endDate)} · {membershipStatusLabel(membership.validity.status)}</p>
      </div>
      <div className="flex flex-wrap items-center gap-3">
        {rowAction?.(membership)}
        <Link aria-label={`Voir l’abonnement : ${membership.plan?.name ?? "formule indisponible"}, ${formatSiteDate(membership.startDate)}`} className={workspaceLinkClass}
          href={workspaceHref(`/dashboard/memberships/${membership.id}`, organizationId)} prefetch={false}>Voir l’abonnement</Link>
      </div>
    </li>)}
  </ul>;
}

export function MembershipPagination({ offset, limit, count, hasMore, href, label = "Pages des abonnements" }: {
  offset: number; limit: number; count: number; hasMore: boolean;
  href: (offset: number) => string; label?: string;
}) {
  return <Pagination
    label={label}
    linkClassName={workspaceLinkClass}
    previous={offset > 0 ? href(Math.max(0, offset - limit)) : null}
    next={hasMore && offset + limit <= MAX_OFFSET ? href(offset + limit) : null}
  >
    Résultats {offset + (count ? 1 : 0)}–{offset + count}
  </Pagination>;
}
