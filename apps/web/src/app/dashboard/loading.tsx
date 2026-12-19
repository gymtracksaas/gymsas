import { WorkspaceLoading } from "./_components/loading-skeletons";
import { CashWidgetSkeleton, dashboardWidgetLayout, WidgetSkeleton } from "./_components/overview/overview-widgets";
import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardLoading() {
  return (
    <WorkspaceLoading label="Loading dashboard">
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
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton className="h-[60px] rounded-2xl" key={index} />
        ))}
      </div>
      <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5">
        <Skeleton className="h-5 w-24" />
        <div className="flex min-w-0 flex-wrap items-end gap-3">
          <div className="flex min-w-44 flex-1 flex-col gap-1.5 sm:max-w-md">
            <Skeleton className="h-4 w-28" />
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
          <Skeleton className="h-11 w-24 rounded-lg" />
        </div>
      </div>
      {dashboardWidgetLayout(
        <WidgetSkeleton title="Expiring soon" />,
        <WidgetSkeleton title="Expired" />,
        <CashWidgetSkeleton />,
      )}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,7fr)_minmax(0,5fr)] lg:items-start">
        <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5">
          <div className="flex items-center gap-2">
            <Skeleton className="h-5 w-16" />
            <Skeleton className="h-4 w-4" />
          </div>
          <div className="flex flex-col gap-2">
            {[0, 1].map((index) => (
              <Skeleton className="h-[68px] rounded-xl" key={index} />
            ))}
          </div>
          <Skeleton className="h-4 w-80 max-w-full" />
        </div>
        <div className="flex flex-col gap-4">
          <div className="grid gap-4 sm:grid-cols-2">
            {[0, 1].map((index) => (
              <div className="flex flex-col gap-2 rounded-2xl border border-border bg-card p-5" key={index}>
                <Skeleton className="h-3 w-16" />
                <Skeleton className="h-8 w-24" />
                <Skeleton className="h-4 w-full" />
                <Skeleton className="h-4 w-2/3" />
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-4 rounded-2xl border border-border bg-card p-5">
            <Skeleton className="h-5 w-48" />
            <Skeleton className="h-10 w-full" />
            <Skeleton className="h-10 w-full" />
          </div>
        </div>
      </div>
    </WorkspaceLoading>
  );
}
