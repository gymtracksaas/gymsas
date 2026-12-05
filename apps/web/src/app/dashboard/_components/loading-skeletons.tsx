import type { ReactNode } from "react";

import { cn } from "@/lib/utils";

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

export function Skeleton({ className }: { className?: string }) {
  return (
    <div
      aria-hidden="true"
      className={cn(
        "animate-pulse rounded-md bg-muted/60 motion-reduce:animate-none",
        className,
      )}
    />
  );
}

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
      <div className="max-w-[90rem]">
        <div
          aria-hidden="true"
          className="flex items-center px-4 pt-5 sm:px-6 lg:min-h-[72px] lg:border-b lg:border-border lg:px-8 lg:py-4"
        >
          <div className="h-3 w-56 max-w-full animate-pulse rounded bg-muted/60 motion-reduce:animate-none" />
        </div>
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
      <div className="flex flex-col gap-3 pb-2">
        <Skeleton className="h-3 w-40" />
        <div className="flex flex-wrap items-start justify-between gap-4">
          <div className="flex flex-col gap-2">
            <Skeleton className="h-9 w-56 sm:h-10" />
            <Skeleton className="h-4 w-80 max-w-full" />
          </div>
          <Skeleton className="h-11 w-36 rounded-lg" />
        </div>
      </div>

      {filters ? (
        <div className="rounded-2xl border border-border bg-card p-5">
          <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
            <Skeleton className="h-11 w-full rounded-lg sm:col-span-2" />
            <Skeleton className="h-11 w-full rounded-lg" />
            <Skeleton className="h-11 w-full rounded-lg" />
          </div>
          <div className="mt-4 flex gap-4">
            <Skeleton className="h-11 w-32 rounded-lg" />
            <Skeleton className="h-11 w-24 rounded-lg" />
          </div>
        </div>
      ) : null}

      {memberSearch ? <MemberSearchCardSkeleton announce={false} /> : null}

      <div className="divide-y divide-border rounded-2xl border border-border bg-card">
        {Array.from({ length: rows }, (_, index) => (
          <div className="flex flex-wrap items-center justify-between gap-3 px-5 py-4" key={index}>
            <div className="flex min-w-0 flex-col gap-2">
              <Skeleton className="h-4 w-44 max-w-full" />
              <Skeleton className="h-3 w-64 max-w-full" />
            </div>
            <Skeleton className="h-4 w-24" />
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
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-9 w-64 sm:h-10" />
        <Skeleton className="h-4 w-96 max-w-full" />
      </div>
      <div className="max-w-2xl rounded-2xl border border-border bg-card p-5 sm:p-7">
        <FormFieldsSkeleton />
      </div>
    </WorkspaceLoading>
  );
}

export function DetailPageSkeleton({ label }: { label: string }) {
  return (
    <WorkspaceLoading label={label}>
      <div className="flex flex-col gap-3 pb-2">
        <Skeleton className="h-3 w-40" />
        <Skeleton className="h-9 w-72 max-w-full sm:h-10" />
      </div>
      <div className="max-w-3xl rounded-2xl border border-border bg-card p-5 sm:p-7">
        <div className="grid gap-5 sm:grid-cols-2">
          {Array.from({ length: 6 }, (_, index) => (
            <div className="flex flex-col gap-2" key={index}>
              <Skeleton className="h-3 w-20" />
              <Skeleton className="h-4 w-full" />
            </div>
          ))}
        </div>
        <div className="mt-6 flex gap-3">
          <Skeleton className="h-11 w-32 rounded-lg" />
          <Skeleton className="h-11 w-36 rounded-lg" />
        </div>
      </div>
      <div className="h-32 rounded-2xl border border-border bg-card p-5">
        <Skeleton className="h-4 w-32" />
        <Skeleton className="mt-4 h-3 w-3/4" />
      </div>
    </WorkspaceLoading>
  );
}

export function MembershipRowsSkeleton({ rows = 2 }: { rows?: number }) {
  return (
    <div aria-busy="true" className="flex flex-col gap-2">
      <p className="sr-only" role="status">
        Loading memberships
      </p>
      <div
        aria-hidden="true"
        className="divide-y divide-border rounded-2xl border border-border bg-card"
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

export function MemberSearchCardSkeleton({ announce = true }: { announce?: boolean }) {
  return (
    <div
      aria-busy="true"
      className="rounded-2xl border border-border bg-card p-5"
    >
      {announce ? (
        <p className="sr-only" role="status">
          Loading member search
        </p>
      ) : null}
      <div aria-hidden="true" className="flex flex-col gap-3">
        <Skeleton className="h-3 w-28" />
        <Skeleton className="h-11 w-full rounded-lg" />
        <div className="flex gap-3">
          <Skeleton className="h-11 w-36 rounded-lg" />
          <Skeleton className="h-11 w-24 rounded-lg" />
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
        <div className="mt-6 divide-y divide-border rounded-2xl border border-border bg-card">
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
    <Skeleton className="h-11 w-full rounded-lg bg-primary/20" />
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
        <Skeleton className="h-10 w-56 max-w-full" />
        {description && <Skeleton className="h-5 w-80 max-w-full" />}
      </div>
      {action && <Skeleton className="h-11 w-36 rounded-lg" />}
    </div>
    {filterCount > 0 && <div className="flex flex-wrap items-end gap-3 rounded-2xl border border-border bg-card p-4 sm:p-5">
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
    <div className="divide-y divide-border rounded-2xl border border-border bg-card">
      {table && <div className="bg-muted/50 px-4 py-3"><Skeleton className="h-5 w-32" /></div>}
      {Array.from({ length: 4 }, (_, index) => (
        <div className="flex items-center justify-between gap-3 px-4 py-3.5" key={index}>
          <Skeleton className="h-6 w-36 max-w-full" />
          <Skeleton className="h-6 w-20" />
        </div>
      ))}
    </div>
  </div>;
}
