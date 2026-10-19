import type { Metadata } from "next";
import Link from "next/link";

import {
  APPLICATION_PAGE_SIZE,
  APPLICATION_STATUS_FILTERS,
  applicationQueueHref,
  describeApplicationStatus,
  resolveOffset,
  resolvePagination,
  resolveStatusFilter,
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
 */
export default async function ApplicationsPage({
  searchParams,
}: {
  searchParams: Promise<{ status?: string; offset?: string }>;
}) {
  const params = await searchParams;
  const status = resolveStatusFilter(params.status);
  const offset = resolveOffset(params.offset);
  const load = await loadApplicationQueue(status, APPLICATION_PAGE_SIZE, offset);

  if (load.kind === "denied") {
    return (
      <section>
        <QueueHeading status={status} />
        <p
          role="alert"
          className="mt-6 rounded-lg border border-rose-500/40 bg-rose-500/10 px-4 py-3 text-rose-200"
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
          className="mt-6 rounded-lg border border-amber-500/40 bg-amber-500/10 px-4 py-3 text-amber-100"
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

      <nav aria-label="Application filters" className="mt-6 flex flex-wrap gap-2">
        {APPLICATION_STATUS_FILTERS.map((filter) => (
          <Link
            key={filter}
            aria-current={filter === status ? "page" : undefined}
            className={
              filter === status
                ? "rounded-lg border border-emerald-400 bg-slate-900 px-3 py-1 text-sm font-semibold text-white"
                : "rounded-lg border border-slate-700 px-3 py-1 text-sm text-slate-300 hover:border-slate-500"
            }
            href={applicationQueueHref(filter, 0)}
          >
            {filter === "all" ? "All states" : describeApplicationStatus(filter)}
          </Link>
        ))}
      </nav>

      {load.rows.length === 0 ? (
        <p className="mt-6 text-slate-300">
          {load.total === 0
            ? "No applications in this state."
            : "No applications on this page."}
        </p>
      ) : (
        <div className="mt-6 overflow-x-auto">
          <table className="min-w-full text-left text-sm">
            <thead className="text-slate-300">
              <tr>
                <th className="px-3 py-2">Name</th>
                <th className="px-3 py-2">Email</th>
                <th className="px-3 py-2">Phone</th>
                <th className="px-3 py-2">Gym</th>
                <th className="px-3 py-2">Submitted</th>
                <th className="px-3 py-2">State</th>
                <th className="px-3 py-2"></th>
              </tr>
            </thead>
            <tbody>
              {load.rows.map((application) => (
                <tr key={application.id} className="border-t border-slate-800">
                  <td className="px-3 py-2">{application.fullName}</td>
                  <td className="px-3 py-2">{application.email}</td>
                  <td className="px-3 py-2">{application.phone}</td>
                  <td className="px-3 py-2">{application.gymName}</td>
                  <td className="px-3 py-2">{application.submittedAt}</td>
                  <td className="px-3 py-2">{describeApplicationStatus(application.status)}</td>
                  <td className="px-3 py-2">
                    <Link href={`/admin/applications/${application.id}`}>Review</Link>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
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
      <div>
        <p className="text-sm font-semibold uppercase tracking-widest text-emerald-400">
          Admin review
        </p>
        <h1 className="mt-2 text-3xl font-semibold">Applications</h1>
        <p className="mt-2 text-slate-300">
          Review Book a Demo requests. Approve is unavailable until provisioning is implemented.
        </p>
      </div>
      <p className="text-sm text-slate-400">Filter: {status}</p>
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
      <p className="mt-6 text-sm text-slate-300">
        This page is past the last application.{" "}
        <Link href={applicationQueueHref(status, 0)}>Back to the first page</Link>
      </p>
    );
  }
  if (pagination.pages <= 1) return null;
  return (
    <nav aria-label="Application pages" className="mt-6 flex items-center gap-4 text-sm">
      {pagination.hasPrevious ? (
        <Link href={applicationQueueHref(status, pagination.offset - pagination.limit)}>
          Previous
        </Link>
      ) : (
        <span className="text-slate-600">Previous</span>
      )}
      <span className="text-slate-300">
        Page {pagination.page} of {pagination.pages} ({pagination.from}–{pagination.to} of{" "}
        {pagination.total})
      </span>
      {pagination.hasNext ? (
        <Link href={applicationQueueHref(status, pagination.offset + pagination.limit)}>Next</Link>
      ) : (
        <span className="text-slate-600">Next</span>
      )}
    </nav>
  );
}
