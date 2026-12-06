import { WorkspaceLoading } from "./_components/loading-skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function DashboardLoading() {
  return (
    <WorkspaceLoading label="Loading dashboard">
      <div className="flex flex-col gap-3 pb-2">
        <Skeleton className="h-3 w-32" />
        <Skeleton className="h-9 w-72 max-w-full sm:h-10" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
        {Array.from({ length: 5 }, (_, index) => (
          <Skeleton className="h-24 rounded-2xl" key={index} />
        ))}
      </div>
      <Skeleton className="h-40 rounded-2xl" />
    </WorkspaceLoading>
  );
}
