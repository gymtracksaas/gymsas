import { Pagination, type PaginationNavigation } from "@/components/pagination";
import { workspaceLinkClass } from "@/components/ui/link-styles";
import Link from "next/link";
import type { ReactNode } from "react";
import type { MembershipWithRelations } from "../relations";
import { memberFullName } from "../../members/contracts";
import { MAX_OFFSET } from "../navigation";
import { workspaceHref } from "../../_lib/workspace-href";
import { formatSiteDate } from "@/lib/format";
import { StatusPill } from "@/components/status";
import type { StatusTone } from "@/lib/ui/presentation";
import { RecordLink, recordInnerLinkClass, recordListClass, recordRowClass } from "../../_components/record-ui";
import { membershipStatusLabel } from "../status-label";
import type { EffectiveMembershipStatus } from "../validity";

export const MEMBERSHIP_LINK = "text-sm font-semibold text-primary underline underline-offset-4 focus-visible:outline-2 focus-visible:outline-offset-4 focus-visible:outline-ring";

export const STATUS_TONES: Record<EffectiveMembershipStatus, StatusTone> = {
  scheduled: "neutral",
  active: "positive",
  expired: "critical",
  cancelled: "neutral",
  suspended: "caution",
};

export function MembershipList({ items, organizationId, rowAction, showMember = true }: {
  items: MembershipWithRelations[];
  organizationId: string;
  showMember?: boolean;
  rowAction?: (membership: MembershipWithRelations) => ReactNode;
}) {
  return <ul className={recordListClass}>
    {items.map((membership) => <li className={`${recordRowClass} max-sm:flex-wrap`} key={membership.id}>
      <div className="min-w-0 flex-1 lg:flex lg:items-center lg:gap-6">
        <div className="min-w-0 lg:flex-1">
          {showMember ? <p>{membership.member ? <Link className={`${recordInnerLinkClass} font-medium`} href={workspaceHref(`/dashboard/members/${membership.memberId}`, organizationId)} prefetch={false} scroll={false}>
            {memberFullName(membership.member)}
          </Link> : <span className="text-muted-foreground">Membre indisponible</span>}</p> : null}
          <p className={showMember ? "mt-0.5" : "font-medium"}>{membership.plan ? <Link className={showMember ? `${recordInnerLinkClass} text-muted-foreground` : recordInnerLinkClass} href={workspaceHref(`/dashboard/plans/${membership.planId}`, organizationId)} prefetch={false}>
            {membership.plan.name}
          </Link> : <span className="text-muted-foreground">Formule indisponible</span>}</p>
        </div>
        <p className="mt-2 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted-foreground tabular-nums lg:mt-0 lg:flex-1"><span>{formatSiteDate(membership.startDate)} – {formatSiteDate(membership.endDate)}</span><span className="sr-only"> · </span><StatusPill label={membershipStatusLabel(membership.validity.status)} tone={STATUS_TONES[membership.validity.status]} /></p>
      </div>
      {rowAction ? <div className="relative z-10 flex flex-wrap items-center gap-2 empty:hidden max-sm:order-last max-sm:basis-full">{rowAction(membership)}</div> : null}
      <RecordLink label={`Voir l’abonnement : ${membership.plan?.name ?? "formule indisponible"}, ${formatSiteDate(membership.startDate)}`} href={workspaceHref(`/dashboard/memberships/${membership.id}`, organizationId)}>Voir l’abonnement</RecordLink>
    </li>)}
  </ul>;
}

export function MembershipPagination({ offset, limit, count, hasMore, href, label = "Pages des abonnements", navigation }: {
  offset: number; limit: number; count: number; hasMore: boolean;
  href: (offset: number) => string; label?: string; navigation?: PaginationNavigation;
}) {
  return <Pagination
    label={label}
    navigation={navigation}
    linkClassName={workspaceLinkClass}
    previous={offset > 0 ? href(Math.max(0, offset - limit)) : null}
    next={hasMore && offset + limit <= MAX_OFFSET ? href(offset + limit) : null}
  >
    Résultats {offset + (count ? 1 : 0)}–{offset + count}
  </Pagination>;
}
