import { Suspense, type ReactNode } from "react";
import Link from "next/link";
import { Skeleton } from "@/components/ui/skeleton";
import { ReminderButtons } from "../../deadlines/reminder-buttons";
import { cn } from "@/lib/utils";
import { formatSiteDate } from "@/lib/format";
import { memberReference } from "@/lib/member-code";
import { loadDashboardOverview } from "../../payments/data";
import { CashDetails, CashDetailsSkeleton, CashTotals, CashTotalsSkeleton } from "./cash-overview";
import { SetupChecklistCard } from "./setup-checklist/setup-checklist-card";
import { SubscriptionReminderBanner } from "./subscription-reminder-banner";
import { DASHBOARD_LINK_CLASS, SECTION_TITLE_CLASS } from "./overview-styles";
import { RenewButton } from "../../deadlines/checkout-triggers";
import { dateMeaningLabels, deadlinePaymentLabel, PLAN_UNKNOWN_LABEL } from "../../deadlines/contracts";

type OverviewRequest = ReturnType<typeof loadDashboardOverview>;

const DASHBOARD_LIST_NOTICE = "Cette liste est temporairement indisponible. Réessayez depuis le tableau de bord.";

export function dashboardWidgetLayout({ setupChecklist, subscriptionBanner, cashTotals, overdue, upcoming, expired, cashDetails }: {
  setupChecklist?: ReactNode;
  subscriptionBanner?: ReactNode;
  cashTotals: ReactNode;
  overdue: ReactNode;
  upcoming: ReactNode;
  expired: ReactNode;
  cashDetails: ReactNode;
}) {
  const lists = Boolean(upcoming || expired);
  return (
    <>
      {setupChecklist}
      {subscriptionBanner}
      {cashTotals}
      {overdue || lists ? (
        <div className={cn("grid gap-x-3 gap-y-3 lg:items-start", lists && "lg:grid-cols-2", lists && overdue && "wide:grid-cols-3")}>
          {overdue ? <div className={cn("min-w-0", lists && "lg:col-span-2 wide:col-span-1")}>{overdue}</div> : null}
          {upcoming}
          {expired}
        </div>
      ) : null}
      {cashDetails}
    </>
  );
}

export function dashboardWidgets({ organizationId, organizationName, identityId, showCash, showDeadlines, showOverdue, showSubscription = false, showSetupChecklist = false, showSchedule = false, ledgerHref, overview: started }: {
  organizationId: string;
  organizationName?: string;
  identityId: string;
  showCash: boolean;
  showDeadlines: boolean;
  showOverdue: boolean;
  showSubscription?: boolean;
  showSetupChecklist?: boolean;
  showSchedule?: boolean;
  ledgerHref: string | null;
  overview?: OverviewRequest;
}) {
  if (!showCash && !showDeadlines && !showOverdue && !showSubscription && !showSetupChecklist && !showSchedule) return null;
  const overview = started ?? loadDashboardOverview(organizationId, identityId, { showCash, showDeadlines, showOverdue, showSubscription, showSetupChecklist, showSchedule });
  return dashboardWidgetLayout({
    setupChecklist: <> {showSchedule ? <Suspense fallback={null}><ScheduleWidget organizationId={organizationId} overview={overview}/></Suspense> : null}{showSetupChecklist ? (
      <Suspense fallback={null}>
        <SetupChecklistWidget organizationId={organizationId} overview={overview} />
      </Suspense>
    ) : null}</>,
    subscriptionBanner: showSubscription ? (
      <Suspense fallback={null}>
        <SubscriptionBannerWidget organizationId={organizationId} organizationName={organizationName} overview={overview} />
      </Suspense>
    ) : null,
    cashTotals: showCash ? (
      <Suspense fallback={<CashTotalsSkeleton />}>
        <CashTotalsWidget ledgerHref={ledgerHref} overview={overview} />
      </Suspense>
    ) : null,
    overdue: showOverdue ? (
      <Suspense fallback={<WidgetSkeleton title="À encaisser en retard" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="overdue" />
      </Suspense>
    ) : null,
    upcoming: showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Abonnements bientôt expirés" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="upcoming" />
      </Suspense>
    ) : null,
    expired: showDeadlines ? (
      <Suspense fallback={<WidgetSkeleton title="Abonnements expirés" />}>
        <DeadlineWidget organizationId={organizationId} overview={overview} view="expired" />
      </Suspense>
    ) : null,
    cashDetails: showCash ? (
      <Suspense fallback={<CashDetailsSkeleton />}>
        <CashDetailsWidget overview={overview} />
      </Suspense>
    ) : null,
  });
}

const DEADLINE_TRAY_CLASS = "flex min-w-0 flex-col gap-2 rounded-3xl bg-muted p-2";
const OVERDUE_LIST_CLASS = "grid gap-2 lg:grid-cols-2 lg:gap-x-2 wide:grid-cols-1";
export function WidgetSkeleton({ title }: { title: string }) {
  return (
    <section aria-label={title} aria-busy="true" className={DEADLINE_TRAY_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3.5 pt-1 max-sm:gap-1 max-sm:px-2">
        <h2 className={SECTION_TITLE_CLASS}>{title}</h2>
        <Skeleton className="h-11 w-14" />
      </div>
      <div className={title === deadlineLists.overdue.title ? OVERDUE_LIST_CLASS : "flex flex-col gap-2"}>
        {[0, 1].map((index) => (
          <div className={cn("flex min-h-32 min-w-0 flex-col gap-2 rounded-2xl bg-background px-3.5 py-3.5", title !== deadlineLists.overdue.title && "wide:min-h-43")} key={index}>
            <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
              <Skeleton className="h-4 w-32 max-w-full" />
              <Skeleton className="h-6 w-40 max-w-full rounded-full" />
            </div>
            <Skeleton className="h-3 w-56 max-w-full" />
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <Skeleton className="h-9 w-24 rounded-full max-sm:h-11" />
              <Skeleton className="h-9 w-36 rounded-full max-sm:h-11" />
            </div>
          </div>
        ))}
      </div>
    </section>
  );
}

const deadlineLists = {
  overdue: {
    title: "À encaisser en retard",
    empty: "Aucun paiement en retard.",
    kind: "overdue",
    dateLabel: dateMeaningLabels.paymentDueOn,
    viewAll: "Voir tout : à encaisser",
    query: "view=unpaid",
  },
  upcoming: {
    title: "Abonnements bientôt expirés",
    empty: "Aucun abonnement n’expire dans les 7 prochains jours.",
    kind: "expiring",
    dateLabel: dateMeaningLabels.membershipEnds,
    viewAll: "Voir tout : à renouveler dans les 7 prochains jours",
    query: "view=renewal&ends=soon",
  },
  expired: {
    title: "Abonnements expirés",
    empty: "Aucun abonnement expiré n’est à renouveler.",
    kind: "expired",
    dateLabel: dateMeaningLabels.membershipEnds,
    viewAll: "Voir tout : à renouveler, abonnements terminés",
    query: "view=renewal&ends=ended",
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

async function CashTotalsWidget({ overview, ledgerHref }: { overview: OverviewRequest; ledgerHref: string | null }) {
  const summary = await overview.summary;
  return summary ? <CashTotals ledgerHref={ledgerHref} summary={summary} /> : (
    <section aria-label="Résumé de la caisse" className="flex min-w-0 flex-col gap-2">
      <h2 className={SECTION_TITLE_CLASS}>Résumé de la caisse</h2>
      <p className="rounded-2xl border border-dashed border-input bg-muted px-4 py-4 text-sm leading-relaxed text-muted-foreground" role="status">
        {DASHBOARD_LIST_NOTICE}
      </p>
    </section>
  );
}

async function CashDetailsWidget({ overview }: { overview: OverviewRequest }) {
  const summary = await overview.summary;
  return summary ? <CashDetails summary={summary} /> : null;
}

function DeadlineList({ list, view, organizationId }: {
  list: Awaited<OverviewRequest["upcoming"]>;
  view: DeadlineListView;
  organizationId: string;
}) {
  const { title, empty, kind, dateLabel, viewAll, query } = deadlineLists[view];
  return (
    <section aria-labelledby={`${kind}-deadlines-heading`} className={DEADLINE_TRAY_CLASS}>
      <div className="flex min-w-0 flex-wrap items-center justify-between gap-2 px-3.5 pt-1 max-sm:gap-1 max-sm:px-2">
        <h2 className={cn(SECTION_TITLE_CLASS, "max-sm:text-[17px] lg:max-wide:text-base")} id={`${kind}-deadlines-heading`}>
          {title}
        </h2>
        <Link
          className={DASHBOARD_LINK_CLASS}
          aria-label={viewAll}
          href={`/dashboard/deadlines?organization=${encodeURIComponent(organizationId)}&${query}`}
          prefetch={false}
        >
          Voir tout<span aria-hidden="true">&nbsp;→</span>
        </Link>
      </div>
      {!list ? (
        <p className="rounded-2xl border border-dashed border-input bg-muted px-4 py-4 text-sm leading-relaxed text-muted-foreground" role="status">
          {DASHBOARD_LIST_NOTICE}
        </p>
      ) : list.items.length === 0 ? (
        <p className="rounded-2xl bg-background px-4 py-8 text-center text-sm leading-relaxed text-muted-foreground">
          {empty}
        </p>
      ) : (
        <ul className={view === "overdue" ? OVERDUE_LIST_CLASS : "flex flex-col gap-2"}>
          {list.items.map((item) => (
            <li
              className="flex min-w-0 flex-col gap-2 rounded-2xl bg-background px-3.5 py-3.5"
              key={`${item.membershipId}:${item.periodId}`}
            >
              <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
                <Link
                  className="min-w-0 truncate text-[15px] font-semibold text-foreground underline-offset-4 hover:underline"
                  href={`/dashboard/memberships/${item.membershipId}?organization=${encodeURIComponent(organizationId)}`}
                  prefetch={false}
                >
                  {item.name}
                </Link>
                <span className={cn("rounded-full px-2.5 py-1 text-xs font-medium text-ticket-foreground tabular-nums", view === "upcoming" ? "bg-focal-soon" : "bg-focal-late")}>
                  {dateLabel}{" "}
                  <time className="whitespace-nowrap" dateTime={item.date}>
                    {formatSiteDate(item.date)}
                  </time>
                </span>
              </div>
              <p className="min-w-0 text-xs break-words text-muted-foreground tabular-nums">
                {memberReference(item)} · {item.site} · {item.plan ?? PLAN_UNKNOWN_LABEL} · {deadlinePaymentLabel(item)}
              </p>
              <div className="flex min-w-0 flex-wrap items-start gap-2">
                {view === "overdue" ? null : (
                  <RenewButton
                    className="h-9 px-3.5 max-sm:h-11"
                    variant="default"
                    membership={{
                      memberId: item.memberId,
                      membershipId: item.membershipId,
                      name: item.name,
                      memberCode: item.memberCode,
                      memberNumber: item.memberNumber,
                      site: item.site,
                    }}
                  />
                )}
                <ReminderButtons kind={kind} row={item} />
              </div>
            </li>
          ))}
        </ul>
      )}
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

async function SubscriptionBannerWidget({ organizationId, organizationName, overview }: { organizationId: string; organizationName?: string; overview: OverviewRequest }) {
  const subscription = await overview.subscription;
  if (!subscription || (!subscription.trial && subscription.reminderKind === null)) return null;
  return <SubscriptionReminderBanner organizationId={organizationId} organizationName={organizationName} subscription={subscription} />;
}

async function SetupChecklistWidget({ organizationId, overview }: { organizationId: string; overview: OverviewRequest }) {
  const checklist = await overview.setupChecklist;
  return checklist ? <SetupChecklistCard organizationId={organizationId} checklist={checklist} /> : null;
}

async function ScheduleWidget({organizationId,overview}:{organizationId:string;overview:OverviewRequest}){
 const rows=await overview.staffSchedule;
 if(rows===null)return null;
 return <section className="rounded-xl border border-border bg-card p-4" aria-label="Planning de l’équipe"><div className="flex flex-wrap justify-between gap-2"><h2 className="font-semibold">Planning de l’équipe</h2><Link href={`/dashboard/schedule?organization=${organizationId}`} className={DASHBOARD_LINK_CLASS}>Voir le planning</Link></div>{rows.length?<ul className="mt-3 grid gap-2">{rows.map(row=><li key={row.id+row.day} className="flex flex-wrap justify-between gap-2 text-sm"><span>{row.staffName} · {row.siteName} {row.needsReplacement?<strong className="text-destructive">À remplacer</strong>:null}</span><span>{row.day} · {row.start}–{row.end}{row.end<row.start?" (+1 j)":""}</span></li>)}</ul>:<p className="mt-2 text-sm text-muted-foreground">Aucun horaire prévu.</p>}</section>;
}
