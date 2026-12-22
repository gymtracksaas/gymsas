import { Table } from "@/components/ui/table";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ArrowRight } from "lucide-react";

import { SESSION_INVALIDATED_REAUTH_PATH } from "@/lib/api/workspace-bootstrap";

import {
  APPLICATION_PAGE_SIZE,
  APPLICATION_STATUS_FILTERS,
  applicationQueueHref,
  describeApplicationStatus,
  resolveOffset,
  resolvePagination,
  resolveStatusFilter,
  type ApplicationStatus,
  type ApplicationStatusFilter,
} from "./_components/application-queue.ts";
import { loadApplicationQueue } from "./_components/application-queue-load.ts";

export const metadata: Metadata = { title: "Applications" };
export const dynamic = "force-dynamic";

/**
 * The Platform Admin application review queue (GYM-77).
 *
 * A request for review, not an account: the queue lists what a visitor
 * submitted through the public Book a Demo form. Approving is GYM-78's
 * command and is not offered here, so the queue can never show an
 * "approved" application that has no provisioned Owner behind it.
 *
 * Presentation only: the filters, the page window, the load outcome and the
 * Review link all come from the existing queue model and load. Restyling must
 * never turn a service failure into an empty queue or a denial into "not found".
 */

/** One focus treatment for every control on the queue. */
const FOCUS =
  "focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring";

/** The dark card surface the whole Admin segment uses. */
const PANEL = "rounded-2xl border border-border bg-card";

/** A status tone repeats the visible state word; it is never the only signal. */
const STATUS_BADGE_CLASS: Readonly<Record<ApplicationStatus, string>> = {
  pending: "border-warning-border bg-warning text-warning-foreground",
  rejected: "border-danger-border bg-danger text-danger-foreground",
  approved: "border-success-border bg-success text-success-foreground",
};

export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>;
}) {
  const params = await searchParams;
  const status = resolveStatusFilter(params.status);
  const offset = resolveOffset(params.offset);
  const load = await loadApplicationQueue(status, APPLICATION_PAGE_SIZE, offset);

  if (load.kind === "unauthenticated") {
    redirect(load.code === "SESSION_INVALIDATED" ? SESSION_INVALIDATED_REAUTH_PATH : "/login");
  }

  if (load.kind === "denied") {
    return (
      <section>
        <QueueHeading status={status} />
        <p
          role="alert"
          className="mt-6 rounded-2xl border border-danger-border bg-danger/40 px-4 py-3 text-sm leading-relaxed text-danger-foreground sm:px-5 sm:py-4"
        >
          {load.message}
        </p>
      </section>
    );
  }

  if (load.kind === "unavailable") {
    return (
      <section>
        <QueueHeading status={status} />
        <p
          role="alert"
          className="mt-6 rounded-2xl border border-warning-border bg-warning/30 px-4 py-3 text-sm leading-relaxed text-warning-foreground sm:px-5 sm:py-4"
        >
          {load.message}
        </p>
      </section>
    );
  }

  const pagination = resolvePagination(load.total, APPLICATION_PAGE_SIZE, offset);

  return (
    <section>
      <QueueHeading status={status} />

      <nav aria-label="Application filters" className="mt-8 flex flex-wrap gap-2">
        {APPLICATION_STATUS_FILTERS.map((filter) => (
          <Link
            key={filter}
            aria-current={filter === status ? "page" : undefined}
            className={
              filter === status
                ? `rounded-full border border-primary/70 bg-primary/10 px-4 py-1.5 text-sm font-semibold text-success-foreground ${FOCUS}`
                : `rounded-full border border-border px-4 py-1.5 text-sm text-foreground/80 transition hover:border-border hover:bg-card hover:text-foreground ${FOCUS}`
            }
            href={applicationQueueHref(filter, 0)}
            prefetch={false}
          >
            {filter === "all" ? "All states" : describeApplicationStatus(filter)}
          </Link>
        ))}
      </nav>

      {load.rows.length === 0 ? (
        <p className={`${PANEL} mt-6 px-5 py-8 text-center text-sm text-foreground/80 sm:px-6`}>
          {load.total === 0
            ? "No applications in this state."
            : "No applications on this page."}
        </p>
      ) : (
        <div className={`${PANEL} mt-6 overflow-hidden`}>
          {/* The table is wider than a narrow column; the named region says so
              without adding a dead tab stop. Row links are the keyboard path. */}
          <div aria-label="Applications" className="relative overflow-x-auto" role="region">
            <Table className="w-full min-w-[880px] text-left text-sm">
              <thead className="border-b border-border bg-background/60 text-xs uppercase tracking-wide text-muted-foreground">
                <tr>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    Name
                  </th>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    Email
                  </th>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    Phone
                  </th>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    Gym
                  </th>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    Submitted
                  </th>
                  <th className="px-5 py-3.5 font-semibold" scope="col">
                    State
                  </th>
                  <th className="px-5 py-3.5" scope="col">
                    <span className="sr-only">Actions</span>
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-border">
                {load.rows.map((application) => (
                  <tr key={application.id} className="transition-colors hover:bg-muted/40">
                    <td className="px-5 py-3.5 font-semibold text-foreground">
                      {application.fullName}
                    </td>
                    <td className="px-5 py-3.5 text-foreground/80">{application.email}</td>
                    <td className="px-5 py-3.5 font-mono text-xs text-muted-foreground">
                      {application.phone}
                    </td>
                    <td className="px-5 py-3.5 text-foreground/80">{application.gymName}</td>
                    <td className="whitespace-nowrap px-5 py-3.5 font-mono text-xs text-muted-foreground">
                      {application.submittedAt}
                    </td>
                    <td className="px-5 py-3.5">
                      <span
                        className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold uppercase tracking-wide ${STATUS_BADGE_CLASS[application.status]}`}
                      >
                        {describeApplicationStatus(application.status)}
                      </span>
                    </td>
                    <td className="px-5 py-3.5 text-right">
                      <Link
                        className={`inline-flex items-center gap-1 rounded-lg border border-border px-3 py-1.5 text-xs font-semibold text-primary transition hover:border-primary/60 hover:bg-primary/10 hover:text-success-foreground ${FOCUS}`}
                        href={`/admin/applications/${application.id}`}
                        prefetch={false}
                      >
                        Review
                        <ArrowRight aria-hidden="true" className="size-3.5 shrink-0" />
                      </Link>
                    </td>
                  </tr>
                ))}
              </tbody>
            </Table>
          </div>
        </div>
      )}

      <QueuePagination
        status={status}
        pagination={pagination}
      />
    </section>
  );
}

function QueueHeading({ status }: { status: ApplicationStatusFilter }) {
  return (
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div className="min-w-0">
        <div className="flex items-center gap-3">
          <span aria-hidden="true" className="h-px w-8 shrink-0 bg-primary" />
          <p className="text-xs font-semibold uppercase tracking-[0.2em] text-primary">
            Admin review
          </p>
        </div>
        <h1 className="mt-4 text-3xl font-semibold tracking-tight text-balance">Applications</h1>
        <p className="mt-2 max-w-2xl text-[15px] leading-relaxed text-foreground/80">
          Review Book a Demo requests. Approve a pending application to provision its gym and protected Owner.
        </p>
      </div>
      <p className="inline-flex items-center gap-1.5 rounded-full border border-border bg-card px-3 py-1 text-xs text-muted-foreground">
        Filter:
        <span className="font-mono text-foreground">{status}</span>
      </p>
    </div>
  );
}

function QueuePagination({
  status,
  pagination,
}: {
  status: ApplicationStatusFilter;
  pagination: ReturnType<typeof resolvePagination>;
}) {
  if (pagination.outOfRange) {
    return (
      <p
        className={`${PANEL} mt-6 flex flex-wrap items-center gap-x-2 gap-y-1 px-5 py-4 text-sm text-foreground/80`}
      >
        This page is past the last application.{" "}
        <Link
          className={`font-semibold text-primary underline-offset-4 transition hover:text-success-foreground hover:underline ${FOCUS}`}
          href={applicationQueueHref(status, 0)}
          prefetch={false}
        >
          Back to the first page
        </Link>
      </p>
    );
  }
  if (pagination.pages <= 1) return null;

  const pageControlClass = `inline-flex items-center rounded-lg border border-border px-3 py-1.5 font-semibold text-foreground transition hover:border-border hover:bg-muted hover:text-foreground ${FOCUS}`;
  const disabledControlClass =
    "inline-flex items-center rounded-lg border border-border px-3 py-1.5 font-semibold text-muted-foreground";

  return (
    <nav
      aria-label="Application pages"
      className={`${PANEL} mt-6 flex flex-wrap items-center justify-between gap-4 px-4 py-3 text-sm sm:px-5`}
    >
      {pagination.hasPrevious ? (
        <Link
          className={pageControlClass}
          href={applicationQueueHref(status, pagination.offset - pagination.limit)}
          prefetch={false}
        >
          Previous
        </Link>
      ) : (
        <span aria-disabled="true" className={disabledControlClass}>
          Previous
        </span>
      )}
      <span className="text-foreground/80">
        Page {pagination.page} of {pagination.pages} ({pagination.from}–{pagination.to} of{" "}
        {pagination.total})
      </span>
      {pagination.hasNext ? (
        <Link
          className={pageControlClass}
          href={applicationQueueHref(status, pagination.offset + pagination.limit)}
          prefetch={false}
        >
          Next
        </Link>
      ) : (
        <span aria-disabled="true" className={disabledControlClass}>
          Next
        </span>
      )}
    </nav>
  );
}
