import type { ReactNode } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { cn } from "@/lib/utils";
import { formatMad, formatSignedMad } from "@/lib/format";
import { formatCount } from "@/lib/ui/presentation";
import { collectorBreakdownRows, type CashBucket, type CashSummary, type CollectorBreakdownRow } from "../../payments/summary-contracts";
import { DASHBOARD_LINK_CLASS, SECTION_TITLE_CLASS } from "./overview-styles";

const CASH_HEADER_CLASS = "flex min-h-11 min-w-0 flex-wrap items-center justify-between gap-2";
const CASH_TOTALS_CLASS = "grid grid-cols-2 gap-3 sm:grid-cols-3";
const CASH_DETAILS_CLASS = "grid gap-3 lg:grid-cols-2";
const CASH_LABEL_CLASS = "text-sm font-medium";
const CASH_BUCKET_CLASS = "@container gap-1 rounded-3xl p-4 sm:p-5";
const CASH_AMOUNT_CLASS = "pt-4 text-[clamp(0.875rem,12cqi,2.25rem)] leading-10 font-semibold tracking-[-0.03em] break-words tabular-nums";
const CASH_COUNT_CLASS = "text-xs leading-5 tabular-nums sm:text-sm sm:leading-5";
const CASH_PANEL_CLASS = "min-w-0 gap-2 rounded-3xl p-5";
const TICKET_CLASS = "ticket-edge flex h-full flex-col bg-ticket px-4 pt-4 pb-7 text-ticket-foreground";

const bucketTones = {
  focal: "bg-focal text-focal-foreground ring-focal",
  plain: "",
  soft: "bg-focal-soft text-ticket-foreground ring-focal-soft",
} as const;

const bucketSizes = {
  focal: { card: "col-span-2 sm:col-span-1", reversal: "min-h-4 sm:min-h-8 lg:min-h-4" },
  plain: { card: "", reversal: "min-h-8 lg:min-h-4" },
  soft: { card: "", reversal: "min-h-8 lg:min-h-4" },
} as const;

const cashPeriods = [
  { key: "today", title: "Aujourd’hui", tone: "focal" },
  { key: "week", title: "Cette semaine", tone: "plain" },
  { key: "month", title: "Ce mois", tone: "soft" },
] as const;

export function CashTotalsSkeleton() {
  return (
    <section aria-label="Résumé de la caisse" aria-busy="true" className="flex flex-col gap-2">
      <div className={CASH_HEADER_CLASS}>
        <h2 className={SECTION_TITLE_CLASS}>Résumé de la caisse</h2>
        <Skeleton className="h-11 w-36" />
      </div>
      <p className="sr-only" role="status">Chargement du résumé de la caisse</p>
      <div className={CASH_TOTALS_CLASS}>
        {cashPeriods.map(({ key, title, tone }) => (
          <Card aria-hidden="true" className={cn(CASH_BUCKET_CLASS, bucketSizes[tone].card)} key={key}>
            <span className={CASH_LABEL_CLASS}>{title}</span>
            <div className={CASH_AMOUNT_CLASS}><Skeleton className="h-10 w-28 max-w-full" /></div>
            <div className={CASH_COUNT_CLASS}><Skeleton className="h-5 w-24 max-w-full" /></div>
            <div className={bucketSizes[tone].reversal} />
          </Card>
        ))}
      </div>
    </section>
  );
}

export function CashDetailsSkeleton() {
  return (
    <section aria-label="Détail de la caisse" aria-busy="true" className="flex flex-col gap-2">
      <h2 className={SECTION_TITLE_CLASS}>Détail de la caisse</h2>
      <div className={CASH_DETAILS_CLASS}>
        <Card aria-hidden="true" className={CASH_PANEL_CLASS}>
          <span className={cn(CASH_LABEL_CLASS, "text-muted-foreground")}>Par encaisseur</span>
          <BreakdownRowsSkeleton />
        </Card>
        <div aria-hidden="true" className="min-w-0 rounded-3xl bg-muted p-4">
          <div className="ticket-edge flex h-full flex-col bg-card px-4 pt-4 pb-7">
            <span className={CASH_LABEL_CLASS}>Par site</span>
            <BreakdownRowsSkeleton />
          </div>
        </div>
      </div>
    </section>
  );
}

function BreakdownRowsSkeleton() {
  return (
    <div className="flex flex-col">
      {[0, 1].map((index) => (
        <div className="flex min-w-0 flex-col gap-2 py-2.5" key={index}>
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-3 w-48 max-w-full" />
        </div>
      ))}
    </div>
  );
}

function BucketCard({ title, bucket, tone }: { title: string; bucket: CashBucket; tone: keyof typeof bucketTones }) {
  return (
    <Card aria-label={title} className={cn(CASH_BUCKET_CLASS, bucketTones[tone], bucketSizes[tone].card)}>
      <h3 className={CASH_LABEL_CLASS}>{title}</h3>
      <p className={CASH_AMOUNT_CLASS}>{formatSignedMad(bucket.netAmountMinor)}</p>
      <p className={CASH_COUNT_CLASS}>{formatCount(bucket.count, "encaissement")}</p>
      <div className={cn("text-xs leading-4 font-medium tabular-nums", bucketSizes[tone].reversal)}>
        {bucket.reversedCount > 0 ? <p>Inversé : {formatMad(bucket.reversedAmountMinor)} ({bucket.reversedCount})</p> : null}
      </div>
    </Card>
  );
}

function LeaderLine({ label, amount, className }: { label: ReactNode; amount: string; className?: string }) {
  return (
    <div className={cn("flex min-w-0 items-baseline gap-2 text-sm", className)}>
      <span className="min-w-0 break-words">{label}</span>
      <span aria-hidden="true" className="min-w-4 flex-1 border-b border-dotted border-current opacity-30" />
      <span className="shrink-0 tabular-nums">{formatSignedMad(amount)}</span>
    </div>
  );
}

function BreakdownRows({ entries, dividerClassName, detailClassName }: {
  entries: CollectorBreakdownRow[];
  dividerClassName: string;
  detailClassName: string;
}) {
  return (
    <ul className="flex flex-col">
      {entries.map((entry) => (
        <li className={cn("flex min-w-0 flex-col gap-1 py-2.5 not-first:border-t", dividerClassName)} key={entry.key}>
          <LeaderLine
            amount={entry.today.netAmountMinor}
            className={entry.emphasized ? "font-semibold" : "font-medium"}
            label={<>{entry.label}<span className="sr-only"> : aujourd’hui</span></>}
          />
          <p className={cn("text-xs break-words tabular-nums", detailClassName)}>
            Cette semaine {formatSignedMad(entry.week.netAmountMinor)} · Ce mois {formatSignedMad(entry.month.netAmountMinor)}
          </p>
        </li>
      ))}
    </ul>
  );
}

function BreakdownHeading({ id, title }: { id: string; title: string }) {
  return (
    <div className="flex items-baseline justify-between gap-3">
      <h3 className={CASH_LABEL_CLASS} id={id}>{title}</h3>
      <span aria-hidden="true" className={cn(CASH_LABEL_CLASS, "opacity-70")}>Aujourd’hui</span>
    </div>
  );
}

export function CashTotals({ summary, ledgerHref }: { summary: CashSummary; ledgerHref: string | null }) {
  return (
    <section aria-labelledby="cash-overview-heading" className="flex flex-col gap-2">
      <div className={CASH_HEADER_CLASS}>
        <h2 className={SECTION_TITLE_CLASS} id="cash-overview-heading">
          Résumé de la caisse
        </h2>
        {ledgerHref ? (
          <Link className={DASHBOARD_LINK_CLASS} href={ledgerHref} prefetch={false}>
            Ouvrir la caisse<span aria-hidden="true">&nbsp;→</span>
          </Link>
        ) : null}
      </div>
      <div className={CASH_TOTALS_CLASS}>
        {cashPeriods.map(({ key, title, tone }) => (
          <BucketCard bucket={summary[key]} key={key} title={title} tone={tone} />
        ))}
      </div>
    </section>
  );
}

export function CashDetails({ summary }: { summary: CashSummary }) {
  const collectorRows = collectorBreakdownRows(summary);
  const siteRows = summary.sites.map((site) => ({ key: site.siteId, label: site.siteName, ...site }));
  return (
    <section aria-labelledby="cash-details-heading" className="flex flex-col gap-2">
      <h2 className={SECTION_TITLE_CLASS} id="cash-details-heading">Détail de la caisse</h2>
      <div className={CASH_DETAILS_CLASS}>
        <Card aria-labelledby="cash-assistants-heading" className={CASH_PANEL_CLASS}>
          <BreakdownHeading id="cash-assistants-heading" title="Par encaisseur" />
          {collectorRows.length
            ? <BreakdownRows detailClassName="text-muted-foreground" dividerClassName="border-border" entries={collectorRows} />
            : <p className="text-sm text-muted-foreground">Aucun encaissement pour le moment.</p>}
        </Card>
        <div className="min-w-0 rounded-3xl bg-muted p-4">
          <div className={TICKET_CLASS}>
            <BreakdownHeading id="cash-sites-heading" title="Par site" />
            <div className="mt-3 border-t border-dashed border-ticket-foreground/30">
              {siteRows.length
                ? <BreakdownRows detailClassName="text-ticket-foreground/70" dividerClassName="border-dashed border-ticket-foreground/30" entries={siteRows} />
                : <p className="py-4 text-sm text-ticket-foreground/70">Aucun encaissement pour le moment.</p>}
            </div>
            <LeaderLine
              amount={summary.today.netAmountMinor}
              className="mt-auto border-t-2 border-ticket-foreground pt-3 text-base font-semibold"
              label="Total aujourd’hui"
            />
          </div>
        </div>
      </div>
    </section>
  );
}
