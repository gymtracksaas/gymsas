import type { ReactNode } from "react";
import { Pagination, type PaginationNavigation } from "@/components/pagination";
import { StatusPill } from "@/components/status";
import { formatMad, formatSiteDate } from "@/lib/format";
import { recordListClass } from "../../_components/record-ui";
import { dateMeaningLabels, paymentLabels, paymentTones, type MemberPeriod } from "../../deadlines/contracts";
import { MAX_OFFSET } from "../../memberships/navigation";
import { MEMBER_PERIODS_LIMIT, type MemberPeriodsRead } from "../member-profile-reads";

export async function MemberPeriods({ periodsRead, offset, href, navigation, rowAction }: {
  periodsRead: MemberPeriodsRead | null;
  offset: number;
  href: (offset: number) => string;
  navigation: PaginationNavigation;
  rowAction: (period: MemberPeriod) => ReactNode;
}) {
  if (!periodsRead) return <p className="text-sm text-danger-foreground" role="alert">Page de règlements invalide. Rouvrez la fiche du membre pour recommencer.</p>;
  const result = await periodsRead;
  if (!result.ok) return <p className="text-sm text-danger-foreground" role="alert">Les règlements sont indisponibles. Rechargez la page pour réessayer.</p>;
  const { items, hasMore } = result.data;
  const previous = offset > 0 ? href(Math.max(0, offset - MEMBER_PERIODS_LIMIT)) : null;
  const next = hasMore && offset + MEMBER_PERIODS_LIMIT <= MAX_OFFSET ? href(offset + MEMBER_PERIODS_LIMIT) : null;
  return <div className="space-y-4">
    {items.length ? <ul className={recordListClass}>
      {items.map((period) => <li className="flex flex-wrap items-center justify-between gap-3 px-4 py-3 text-sm sm:px-5" key={period.id}>
        <div className="min-w-0">
          <p className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
            <span className="font-medium tabular-nums">Prix normal : {formatMad(period.amountMinor)}</span>
            {" "}
            <StatusPill label={paymentLabels[period.paymentState]} tone={paymentTones[period.paymentState]} />
          </p>
          <p className="mt-0.5 text-muted-foreground tabular-nums">{dateMeaningLabels.paymentDueOn} <time dateTime={period.dueDate}>{formatSiteDate(period.dueDate)}</time></p>
        </div>
        <div className="flex flex-wrap items-center gap-2 empty:hidden">{rowAction(period)}</div>
      </li>)}
    </ul> : <p className="text-sm text-muted-foreground">{offset > 0 ? "Aucun règlement sur cette page." : "Aucun règlement pour ce membre."}</p>}
    {previous || next ? <Pagination appearance="operational" label="Pages des règlements" navigation={navigation} next={next} previous={previous} /> : null}
  </div>;
}
