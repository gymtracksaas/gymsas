import { WorkspaceLoading } from "./_components/loading-skeletons";
import { CashWidgetSkeleton, dashboardWidgetLayout, WidgetSkeleton } from "./_components/overview/overview-widgets";
import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardLoading() {
  return (
    <WorkspaceLoading label="Chargement du tableau de bord">
      <section className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center gap-x-3.5 gap-y-2">
          <Skeleton className="h-9 w-72 max-w-full sm:h-10" />
          <Skeleton className="h-6 w-20 rounded-full" />
          <Skeleton className="h-6 w-20 rounded-full" />
        </div>
        <Skeleton className="h-4 w-96 max-w-full" />
        <div className="flex min-w-0 flex-wrap items-center gap-2">
          <Skeleton className="h-11 w-40 rounded-lg" />
          <Skeleton className="h-11 w-28 rounded-lg" />
        </div>
      </section>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5">
        <Skeleton className="h-5 w-24" />
        <div className="flex min-w-0 flex-col items-stretch gap-3 sm:flex-row sm:flex-wrap sm:items-end">
          <div className="flex min-w-0 flex-1 flex-col gap-1.5 sm:min-w-44 sm:max-w-md">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
          <Skeleton className="h-11 w-24 rounded-lg" />
        </div>
      </div>
      {dashboardWidgetLayout(
        <WidgetSkeleton title="Abonnements bientôt expirés" />,
        <WidgetSkeleton title="Abonnements expirés" />,
        <CashWidgetSkeleton />,
        <WidgetSkeleton title="Paiements en retard" />,
      )}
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
