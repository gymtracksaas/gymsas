import { ActionLink } from "@/components/actions";
import { StatusPill } from "@/components/status";
import { formatMad, formatSiteDate } from "@/lib/format";
import { insuranceStatusText, type InsuranceHistory, type InsuranceSummary } from "../insurance-contracts";

const kindLabels = { once: "Une seule fois", yearly: "12 mois", calendar: "Année civile" };

export function MemberInsurance({ summary, history, firstHref, nextHref, hasAnchor }: {
  summary: InsuranceSummary; history: InsuranceHistory; firstHref: string; nextHref: string | null; hasAnchor: boolean;
}) {
  const chained = summary.status === "paid" && summary.nextStartsOn ? summary.nextStartsOn : null;
  return <section aria-labelledby="member-insurance-title" className="flex min-w-0 flex-col gap-3">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="text-lg font-semibold" id="member-insurance-title">Assurance</h2>
      <StatusPill label={insuranceStatusText(chained ? { status: summary.status, endsOn: summary.endsOn } : summary)} tone={summary.status === "paid" || summary.status === "lifetime" ? "positive" : "neutral"} />
    </div>
    {chained ? <p className="text-sm text-muted-foreground">Prochaine assurance dès le {formatSiteDate(chained)}.</p> : null}
    {history.items.length === 0 ? <p className="text-sm text-muted-foreground">{hasAnchor ? "Aucune assurance enregistrée sur cette page." : "Aucune assurance enregistrée."}</p> :
      <ul className="divide-y rounded-xl border">
        {history.items.map((period) => <li key={period.id} className="flex flex-col gap-1 p-3 text-sm">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <span className="font-medium">{kindLabels[period.kind]}</span>
            <StatusPill label={period.cancelled ? "Annulée" : "Payée"} tone={period.cancelled ? "neutral" : "positive"} />
          </div>
          <span>Du {formatSiteDate(period.startsOn)} {period.endsOn ? `au ${formatSiteDate(period.endsOn)}` : "à vie"}</span>
          {period.paymentId && period.priceMinor ? <p className="break-all text-muted-foreground">{formatMad(period.priceMinor)} · Reçu {period.receiptNumber ?? period.paymentId}</p> : null}
        </li>)}
      </ul>}
    <div className="flex flex-wrap gap-2">
      {hasAnchor ? <ActionLink emphasis="secondary" href={firstHref} scroll={false}>Premières assurances</ActionLink> : null}
      {nextHref ? <ActionLink emphasis="secondary" href={nextHref} scroll={false}>Assurances suivantes</ActionLink> : null}
    </div>
  </section>;
}
