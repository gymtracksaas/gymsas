import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { ReminderButtons } from "../../deadlines/reminder-buttons";
import { formatMad, formatSiteDate } from "@/lib/format";
import { loadDashboardOverview } from "../../payments/data";
import { collectorBreakdownRows, type CashBucket, type CashSummary, type CollectorBreakdownRow } from "../../payments/summary-contracts";
import { RenewButton } from "../../deadlines/checkout-triggers";
import { dashboardPaymentLabels, dateMeaningLabels, PLAN_UNKNOWN_LABEL } from "../../deadlines/contracts";

type OverviewRequest = ReturnType<typeof loadDashboardOverview>;

export const DASHBOARD_LINK_CLASS =
  "inline-flex min-h-11 w-fit items-center text-sm font-semibold text-primary transition-colors hover:text-success-foreground focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background focus-visible:outline-none";

const DASHBOARD_LIST_NOTICE = "This list is temporarily unavailable. Try again from the dashboard.";

export function dashboardWidgetLayout(upcoming: ReactNode, expired: ReactNode, cash: ReactNode, overdue: ReactNode) {
  return (
    <>
      {overdue}
      {upcoming || expired ? (
        <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
          {upcoming}
          {expired}
        </div>
      ) : null}
      {cash}
    </>
  );
}

export function dashboardWidgets({ organizationId, identityId, showCash, showDeadlines, showOverdue, ledgerHref, overview: started }: {
  organizationId: string;
  identityId: string;
  showCash: boolean;
  showDeadlines: boolean;
  showOverdue: boolean;
  ledgerHref: string | null;
  overview?: OverviewRequest;
}) {
  if (!showCash && !showDeadlines && !showOverdue) return null;
  const overview = started ?? loadDashboardOverview(organizationId, identityId, { showCash, showDeadlines, showOverdue });
  return dashboardWidgetLayout(
    showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Expiring soon" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="upcoming" />
      </Suspense>
    ) : null,
    showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Expired" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="expired" />
      </Suspense>
    ) : null,
    showCash ? (
      <Suspense fallback={<CashWidgetSkeleton />}>
        <CashWidget ledgerHref={ledgerHref} overview={overview} />
      </Suspense>
    ) : null,
    showOverdue ? (
      <Suspense fallback={<WidgetSkeleton title="Overdue payments" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="overdue" />
      </Suspense>
    ) : null,
  );
}

export function CashWidgetSkeleton() {
  return (
    <section aria-label="Cash overview" aria-busy="true" className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">Cash overview</h2>
        <Skeleton className="h-11 w-36" />
      </div>
      <p className="sr-only" role="status">Loading cash overview</p>
      <div className="grid gap-3 sm:grid-cols-3">
        {["Today", "This week", "This month"].map((title) => (
          <Card aria-hidden="true" className="gap-1.5 rounded-2xl p-4" key={title}>
            <span className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{title}</span>
            <Skeleton className="h-8 w-28" />
            <Skeleton className="h-5 w-20" />
          </Card>
        ))}
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        {["By site", "By assistant"].map((title) => (
          <Card aria-hidden="true" className="gap-2 rounded-2xl p-5" key={title}>
            <span className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{title}</span>
            <div className="flex flex-col gap-2.5">
              {[0, 1].map((index) => (
                <div className="flex min-w-0 items-baseline justify-between gap-4 py-1.5" key={index}>
                  <Skeleton className="h-4 w-24 max-w-full" />
                  <Skeleton className="h-4 w-40 max-w-full" />
                </div>
              ))}
            </div>
          </Card>
        ))}
      </div>
    </section>
  );
}

export function WidgetSkeleton({ title }: { title: string }) {
  return (
    <section aria-label={title} aria-busy="true" className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold">{title}</h2>
        <Skeleton className="h-11 w-14" />
      </div>
      <div className="flex flex-col gap-2">
        {[0, 1].map((index) => (
          <div className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-background px-3.5 py-3" key={index}>
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
              <Skeleton className="h-4 w-32 max-w-full" />
              <Skeleton className="h-4 w-20" />
            </div>
            <Skeleton className="h-3 w-56 max-w-full" />
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Skeleton className="h-9 w-24 rounded-lg" />
              <Skeleton className="h-9 w-28 rounded-lg" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const deadlineLists = {
  overdue: {
    title: "Overdue payments",
    empty: "No overdue payment.",
    kind: "overdue",
    dateLabel: dateMeaningLabels.en.paymentDueOn,
    viewAll: "View all overdue payments",
  },
  upcoming: {
    title: "Expiring soon",
    empty: "No membership expires in the next 7 days.",
    kind: "expiring",
    dateLabel: dateMeaningLabels.en.membershipEnds,
    viewAll: "View all memberships expiring soon",
  },
  expired: {
    title: "Expired",
    empty: "No expired membership needs renewal.",
    kind: "expired",
    dateLabel: dateMeaningLabels.en.membershipEnds,
    viewAll: "View all expired memberships",
  },
} as const;

type DeadlineListView = keyof typeof deadlineLists;

async function DeadlineWidget({ organizationId, overview, view }: {
  organizationId: string;
  overview: OverviewRequest;
  view: DeadlineListView;
}) {
  return <DeadlineList list={await overview[view]} organizationId={organizationId} view={view} />;
}

async function CashWidget({ overview, ledgerHref }: { overview: OverviewRequest; ledgerHref: string | null }) {
  const summary = await overview.summary;
  return summary ? <CashOverview ledgerHref={ledgerHref} summary={summary} /> : (
    <section aria-label="Cash overview" className="flex flex-col gap-3">
      <h2 className="text-base font-semibold">Cash overview</h2>
      <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground" role="status">
        {DASHBOARD_LIST_NOTICE}
      </p>
    </section>
  );
}

function DeadlineList({ list, view, organizationId }: {
  list: Awaited<OverviewRequest["upcoming"]>;
  view: DeadlineListView;
  organizationId: string;
}) {
  const { title, empty, kind, dateLabel, viewAll } = deadlineLists[view];
  return (
    <section aria-labelledby={`${kind}-deadlines-heading`} className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold" id={`${kind}-deadlines-heading`}>
          {title}
        </h2>
        <Link
          className={DASHBOARD_LINK_CLASS}
          aria-label={viewAll}
          href={`/dashboard/deadlines?organization=${encodeURIComponent(organizationId)}&view=${view}`}
          prefetch={false}
        >
          View all
        </Link>
      </div>
      {!list ? (
        <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground" role="status">
          {DASHBOARD_LIST_NOTICE}
        </p>
      ) : list.items.length === 0 ? (
        <p className="rounded-2xl border border-border bg-card px-4 py-3 text-sm leading-relaxed text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul className="flex flex-col gap-2">
          {list.items.map((item) => (
            <li
              className="flex min-w-0 flex-col gap-2 rounded-xl border border-border bg-background px-3.5 py-3"
              key={`${item.membershipId}:${item.periodId}`}
            >
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                <Link
                  className="min-w-0 truncate font-medium text-primary underline-offset-4 hover:underline"
                  href={`/dashboard/memberships/${item.membershipId}?organization=${encodeURIComponent(organizationId)}`}
                  prefetch={false}
                >
                  {item.name}
                </Link>
                <span className="text-sm text-muted-foreground tabular-nums">
                  {dateLabel}{" "}
                  <time className="whitespace-nowrap" dateTime={item.date}>
                    {formatSiteDate(item.date)}
                  </time>
                </span>
              </div>
              <p className="min-w-0 text-xs break-words text-muted-foreground tabular-nums">
                {item.memberNumber} · {item.site} · {item.plan ?? PLAN_UNKNOWN_LABEL} · {dashboardPaymentLabels[item.paymentState]}
              </p>
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                {view === "overdue" ? null : (
                  <RenewButton
                    membership={{
                      membershipId: item.membershipId,
                      name: item.name,
                      memberNumber: item.memberNumber,
                      site: item.site,
                    }}
                  />
                )}
                <ReminderButtons date={item.date} kind={kind} name={item.name} phone={item.phone} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function BucketCard({ title, bucket }: { title: string; bucket: CashBucket }) {
  return (
    <Card aria-label={title} className="gap-1.5 rounded-2xl p-4">
      <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase">{title}</h3>
      <p className="text-2xl font-semibold tracking-tight break-words tabular-nums">{formatMad(bucket.netAmountMinor)}</p>
      <p className="text-sm text-muted-foreground tabular-nums">{bucket.count} collection{bucket.count === 1 ? "" : "s"}</p>
      {bucket.reversedCount > 0 ? (
        <p className="text-sm text-warning-foreground tabular-nums">
          Reversed: {formatMad(bucket.reversedAmountMinor)} ({bucket.reversedCount})
        </p>
      ) : null}
    </Card>
  );
}

function CashOverview({ summary, ledgerHref }: { summary: CashSummary; ledgerHref: string | null }) {
  const collectorRows = collectorBreakdownRows(summary);
  const breakdownRows = (entries: CollectorBreakdownRow[]) => (
    <ul className="flex flex-col divide-y divide-border">
      {entries.map((entry) => (
        <li className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5" key={entry.key}>
          <span className={`min-w-0 break-words text-sm ${entry.emphasized ? "font-semibold text-foreground" : "font-medium"}`}>{entry.label}</span>
          <span className={`min-w-0 text-sm break-words tabular-nums ${entry.emphasized ? "font-semibold text-foreground" : "text-muted-foreground"}`}>
            Today {formatMad(entry.today.netAmountMinor)} · This week {formatMad(entry.week.netAmountMinor)} · This month {formatMad(entry.month.netAmountMinor)}
          </span>
        </li>
      ))}
    </ul>
  );
  return (
    <section aria-labelledby="cash-overview-heading" className="flex flex-col gap-3">
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
        <h2 className="text-base font-semibold" id="cash-overview-heading">
          Cash overview
        </h2>
        {ledgerHref ? (
          <Link className={DASHBOARD_LINK_CLASS} href={ledgerHref} prefetch={false}>
            Open the cash ledger
          </Link>
        ) : null}
      </div>
      <div className="grid gap-3 sm:grid-cols-3">
        <BucketCard bucket={summary.today} title="Today" />
        <BucketCard bucket={summary.week} title="This week" />
        <BucketCard bucket={summary.month} title="This month" />
      </div>
      <div className="grid gap-4 lg:grid-cols-2 lg:items-start">
        <Card aria-labelledby="cash-sites-heading" className="gap-2 rounded-2xl p-5">
          <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase" id="cash-sites-heading">
            By site
          </h3>
          {summary.sites.length
            ? breakdownRows(summary.sites.map((site) => ({ key: site.siteId, label: site.siteName, ...site })))
            : <p className="text-sm text-muted-foreground">No collections yet.</p>}
        </Card>
        <Card aria-labelledby="cash-assistants-heading" className="gap-2 rounded-2xl p-5">
          <h3 className="text-[11px] font-semibold tracking-[0.1em] text-muted-foreground uppercase" id="cash-assistants-heading">
            By assistant
          </h3>
          {collectorRows.length
            ? breakdownRows(collectorRows)
            : <p className="text-sm text-muted-foreground">No collections yet.</p>}
        </Card>
      </div>
    </section>
  );
}

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1 py-3.5 first:pt-0 last:pb-0 sm:flex-row sm:items-baseline sm:justify-between sm:gap-6">
      <dt className="text-sm text-muted-foreground">{label}</dt>
      <dd className="text-sm font-medium break-words sm:text-right">{children}</dd>
    </div>
  );
}
