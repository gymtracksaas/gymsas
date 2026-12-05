import { FormFieldsSkeleton } from "@/app/dashboard/_components/loading-skeletons";
import { Skeleton } from "@/components/ui/skeleton";

export default function NewOrganizationLoading() {
  return <section aria-busy="true">
    <p className="sr-only" role="status">Loading organization creation</p>
    <Skeleton className="h-5 w-28" />
    <Skeleton className="mt-4 h-5 w-56 max-w-full" />
    <Skeleton className="mt-2 h-9 w-72 max-w-full" />
    <Skeleton className="mt-2 h-12 w-full max-w-3xl" />
    <div className="mt-6 grid max-w-5xl grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_minmax(300px,0.7fr)] xl:items-start">
      <div className="rounded-2xl border border-border bg-card p-6">
        <FormFieldsSkeleton />
      </div>
      <div className="rounded-2xl border border-border bg-background/60 p-6">
        <Skeleton className="mb-3 h-5 w-40 max-w-full" />
        <Skeleton className="h-24 w-full" />
      </div>
    </div>
  </section>;
}
