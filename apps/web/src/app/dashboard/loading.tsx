import { WorkspaceLoading } from "./_components/loading-skeletons";
import { CashDetailsSkeleton, CashTotalsSkeleton } from "./_components/overview/cash-overview";
import { dashboardWidgetLayout, WidgetSkeleton } from "./_components/overview/overview-widgets";
import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardLoading() {
  return (
    <WorkspaceLoading label="Chargement du tableau de bord">
      <section className="flex flex-col gap-4 pb-2 wide:flex-row wide:items-end wide:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
          <Skeleton className="h-9 w-72 max-w-full sm:h-10" />
          <Skeleton className="h-6 w-20 rounded-full" />
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
        <Skeleton className="h-6 w-96 max-w-full" />
        </div>
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Skeleton className="h-11 w-60 rounded-full" />
          <Skeleton className="h-11 w-40 rounded-full sm:h-10" />
        </div>
      </section>
      <div className="mb-2 rounded-2xl border border-border bg-card p-4">
        <div className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-44">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-11 w-full rounded-xl" />
          </div>
          <Skeleton className="h-11 w-28 rounded-full" />
        </div>
      </div>
      {dashboardWidgetLayout({
        cashTotals: <CashTotalsSkeleton />,
        overdue: <WidgetSkeleton title="Paiements en retard" />,
        upcoming: <WidgetSkeleton title="Abonnements bientôt expirés" />,
        expired: <WidgetSkeleton title="Abonnements expirés" />,
        cashDetails: <CashDetailsSkeleton />,
      })}
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:hidden">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton className="h-11 rounded-2xl" key={index} />
        ))}
      </div>
      <div className="flex min-h-11 items-center rounded-2xl border border-border bg-card px-5 py-3">
        <Skeleton className="h-5 w-28" />
      </div>
    </WorkspaceLoading>
  );
}
