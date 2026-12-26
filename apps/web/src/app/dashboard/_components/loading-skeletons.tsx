import type { ReactNode } from "react";

import { Skeleton } from "@/components/ui/skeleton";
import { phoneRows } from "./phone-rows";

/**
 * Content-only loading placeholders for converted staff screens.
 *
 * The staff shell is rendered by each page, not by a dashboard layout, so a
 * route-level `loading.tsx` replaces the page content (including the sidebar)
 * while the next page streams. These placeholders deliberately render no
 * navigation, account identity or controls: the left gutter reserves the
 * expanded sidebar width so the content does not jump horizontally, but the
 * real sidebar is not duplicated. The root `AdminShell` remains mounted for
 * Admin routes and is handled separately.
 */

export function WorkspaceLoading({
  label,
  children,
}: {
  label: string;
  children: ReactNode;
}) {
  return (
    <main aria-busy="true" className="min-w-0">
      <p className="sr-only" role="status">
        {label}
      </p>
      <div className="mx-auto max-w-[100rem]">
        <div className="flex flex-col gap-4 px-4 pt-6 pb-10 sm:px-6 lg:px-8">
          {children}
        </div>
      </div>
    </main>
  );
}

export function ListPageSkeleton({
  label,
  filters = false,
  memberSearch = false,
  rows = 4,
}: {
  label: string;
  filters?: boolean;
  memberSearch?: boolean;
  rows?: number;
}) {
  return (
    <WorkspaceLoading label={label}>
      <div className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-8 w-56 sm:h-11" />
          <Skeleton className="h-5 w-80 max-w-full" />
        </div>
        <Skeleton className="h-11 w-36 rounded-full" />
      </div>

      {filters ? (
        <div className="flex flex-wrap items-end gap-3 rounded-3xl bg-muted p-4 sm:px-5">
          {["w-full sm:w-auto sm:min-w-72 sm:flex-[2]", "min-w-36 flex-1", "min-w-36 flex-1"].map((width, index) => (
            <div className={`flex flex-col gap-1.5 ${width}`} key={index}>
              <Skeleton className="h-3.5 w-24" />
              <Skeleton className="h-11 w-full rounded-lg" />
            </div>
          ))}
        </div>
      ) : null}

      {memberSearch ? <MemberSearchCardSkeleton announce={false} /> : null}

      <div className="divide-y divide-border rounded-3xl border border-border bg-card">
        {Array.from({ length: rows }, (_, index) => (
          <div className="flex min-h-[4.5rem] items-center gap-4 px-4 py-3.5 sm:px-5" key={index}>
            <div className="flex min-w-0 flex-1 flex-col gap-2">
              <Skeleton className="h-4 w-44 max-w-full" />
              <Skeleton className="h-3 w-64 max-w-full" />
            </div>
            <Skeleton className="h-6 w-16 rounded-full" />
          </div>
        ))}
      </div>
    </WorkspaceLoading>
  );
}

export function FormPageSkeleton({ label }: { label: string }) {
  return (
    <WorkspaceLoading label={label}>
      <div className="flex flex-col gap-3 pb-2">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-8 w-64 sm:h-11" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="max-w-2xl rounded-3xl border border-border bg-card p-5 sm:p-7">
        <FormFieldsSkeleton />
      </div>
    </WorkspaceLoading>
  );
}

export function DetailPageSkeleton({ label }: { label: string }) {
  return (
    <WorkspaceLoading label={label}>
      <div className="flex flex-col gap-3">
        <Skeleton className="h-4 w-36" />
        <Skeleton className="h-8 w-72 max-w-full sm:h-11" />
      </div>
      <div className="max-w-3xl rounded-3xl border border-border bg-card p-5 sm:p-6">
        <div className="grid gap-5 sm:grid-cols-2">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="flex flex-col gap-2" key={index}>
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-40 max-w-full" />
            </div>
          ))}
        </div>
      </div>
    </WorkspaceLoading>
  );
}

export function MembershipRowsSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <p className="sr-only" role="status">
        Chargement des abonnements
      </p>
      <div
        aria-hidden="true"
        className="divide-y divide-border rounded-3xl border border-border bg-card"
      >
        {Array.from({ length: rows }, (_, index) => (
          <div className="flex flex-col gap-2 px-5 py-4" key={index}>
            <Skeleton className="h-4 w-40 max-w-full" />
            <Skeleton className="h-3 w-56 max-w-full" />
          </div>
        ))}
      </div>
    </div>
  );
}

function MemberSearchCardSkeleton({ announce = true }: { announce?: boolean }) {
  return (
    <div
      aria-busy="true"
      className="rounded-3xl bg-muted p-5"
    >
      {announce ? (
        <p className="sr-only" role="status">
          Chargement de la recherche de membres
        </p>
      ) : null}
      <div aria-hidden="true" className="flex flex-col gap-3">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-11 w-full rounded-lg" />
        <div className="flex gap-3">
          <Skeleton className="h-11 w-36 rounded-full" />
          <Skeleton className="h-11 w-24 rounded-full" />
        </div>
      </div>
    </div>
  );
}

export function AdminQueueSkeleton({ label }: { label: string }) {
  return (
    <section aria-busy="true">
      <p className="sr-only" role="status">
        {label}
      </p>
      <div aria-hidden="true">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <div className="h-4 w-32 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="mt-2 h-9 w-64 animate-pulse rounded bg-muted motion-reduce:animate-none" />
            <div className="mt-2 h-4 w-80 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
          </div>
        </div>
        <div className="mt-6 flex flex-wrap gap-2">
          {Array.from({ length: 4 }, (_, index) => (
            <div className="h-9 w-28 animate-pulse rounded-full bg-card motion-reduce:animate-none" key={index} />
          ))}
        </div>
        <div className="mt-6 divide-y divide-border rounded-3xl border border-border bg-card">
          {Array.from({ length: 4 }, (_, index) => (
            <div className="flex flex-col gap-2 px-5 py-4" key={index}>
              <div className="h-4 w-48 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
              <div className="h-3 w-72 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

export function AdminDetailSkeleton({ label }: { label: string }) {
  return (
    <section aria-busy="true">
      <p className="sr-only" role="status">
        {label}
      </p>
      <div aria-hidden="true">
        <div className="h-4 w-32 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div className="mt-2 h-9 w-72 max-w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
        <div className="mt-6 rounded-2xl border border-border bg-card p-5">
          <div className="grid gap-5 sm:grid-cols-2">
            {Array.from({ length: 6 }, (_, index) => (
              <div className="flex flex-col gap-2" key={index}>
                <div className="h-3 w-20 animate-pulse rounded bg-muted motion-reduce:animate-none" />
                <div className="h-4 w-full animate-pulse rounded bg-muted motion-reduce:animate-none" />
              </div>
            ))}
          </div>
        </div>
        <div className="mt-4 h-36 rounded-2xl border border-border bg-card p-5">
          <div className="h-4 w-40 animate-pulse rounded bg-muted motion-reduce:animate-none" />
          <div className="mt-4 h-3 w-3/4 animate-pulse rounded bg-muted motion-reduce:animate-none" />
        </div>
      </div>
    </section>
  );
}

export function FormFieldsSkeleton({ fields = 5 }: { fields?: number }) {
  return <div className="flex flex-col gap-5">
    {Array.from({ length: fields }, (_, index) => (
      <div className="flex flex-col gap-1.5" key={index}>
        <Skeleton className="h-3 w-24" />
        <Skeleton className="h-11 w-full rounded-lg" />
      </div>
    ))}
    <Skeleton className="h-11 w-full rounded-full bg-primary/20" />
  </div>;
}

export function OperationalListSkeleton({ label, filterCount = 0, action, description }: {
  label: string;
  filterCount?: number;
  action?: boolean;
  description?: boolean;
}) {
  return <WorkspaceLoading label={label}>
    <div className="flex flex-wrap items-start justify-between gap-4">
      <div className="min-w-0 space-y-2">
        <Skeleton className="h-8 w-56 max-w-full sm:h-11" />
        {description && <Skeleton className="h-5 w-80 max-w-full" />}
      </div>
      {action && <Skeleton className="h-11 w-36 rounded-full" />}
    </div>
    {filterCount > 0 && <div className="flex flex-wrap items-end gap-3 rounded-3xl bg-muted p-4 sm:px-5">
      {Array.from({ length: filterCount }, (_, index) => (
        <div className="flex min-w-44 flex-1 flex-col gap-1.5 sm:max-w-56" key={index}>
          <Skeleton className="h-5 w-20" />
          <Skeleton className="h-11 w-full rounded-lg" />
        </div>
      ))}
    </div>}
    <ListRowsSkeleton label={label} table={filterCount > 0} />
  </WorkspaceLoading>;
}

export function ListRowsSkeleton({ label, table = false }: { label: string; table?: boolean }) {
  return <div aria-busy="true">
    <p className="sr-only" role="status">{label}</p>
    <div className={table ? `${phoneRows.body} sm:rounded-2xl sm:border sm:border-border sm:bg-card` : "divide-y divide-border rounded-3xl border border-border bg-card"}>
      {table && <div className="bg-muted/50 px-4 py-3 max-sm:hidden"><Skeleton className="h-5 w-32" /></div>}
      {Array.from({ length: 4 }, (_, index) => (
        <div className={`flex items-center justify-between gap-3 px-4 py-3.5 ${table ? phoneRows.row : ""}`} key={index}>
          <Skeleton className="h-6 w-36 max-w-full" />
          <Skeleton className="h-6 w-20" />
          {table && <div className="col-span-2 flex flex-col gap-3 sm:hidden"><Skeleton className="h-10 w-48 max-w-full" /><Skeleton className="h-11 w-full rounded-lg" /></div>}
        </div>
      ))}
    </div>
  </div>;
}
