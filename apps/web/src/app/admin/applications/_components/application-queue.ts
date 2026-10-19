/**
 * The application review queue model (GYM-77).
 *
 * Pure data and pure functions: no React, no Next.js, no request context, no
 * transport. Every decision the queue makes — which stored states exist, which
 * applications may still be decided, what a page window contains and which
 * filter is valid — is made here so it can be unit-tested directly.
 *
 * Two invariants this file exists to hold:
 *
 *   1. A stored decision state is never invented. The queue renders the states
 *      the API returns; `approved` is a real stored state of GYM-78's future
 *      approval, not a button that pretends to work.
 *   2. An application can only be rejected while it is pending. A decided
 *      application offers no reject control at all.
 */

export type ApplicationStatus = "pending" | "rejected" | "approved";

export type ApplicationStatusFilter = ApplicationStatus | "all";

export const APPLICATION_STATUS_FILTERS: readonly ApplicationStatusFilter[] = [
  "pending",
  "rejected",
  "approved",
  "all",
];

/** The queue page size. It matches the API's own default window. */
export const APPLICATION_PAGE_SIZE = 25;

export interface ApplicationQueueRow {
  readonly id: string;
  readonly fullName: string;
  readonly email: string;
  readonly phone: string;
  readonly gymName: string;
  readonly status: ApplicationStatus;
  readonly decisionVersion: number;
  readonly submittedAt: string;
  readonly decidedAt: string | null;
  readonly decidedByAuthUserId: string | null;
}

export interface ApplicationQueuePage {
  readonly rows: readonly ApplicationQueueRow[];
  readonly total: number;
}

export interface ApplicationPagination {
  readonly offset: number;
  readonly limit: number;
  readonly page: number;
  readonly pages: number;
  readonly total: number;
  readonly hasPrevious: boolean;
  readonly hasNext: boolean;
  readonly from: number;
  readonly to: number;
  /** The requested window starts past the last application. */
  readonly outOfRange: boolean;
}

/** The filter a queue link may carry. Anything else falls back to `pending`. */
export function resolveStatusFilter(value: unknown): ApplicationStatusFilter {
  if (
    typeof value === "string" &&
    (APPLICATION_STATUS_FILTERS as readonly string[]).includes(value)
  ) {
    return value as ApplicationStatusFilter;
  }
  return "pending";
}

/** The window a queue link may carry. Anything malformed falls back to page 1. */
/** The window a queue link may carry. Anything malformed is the first page. */
export function resolveOffset(value: unknown): number {
  if (typeof value !== "string" || !/^[0-9]+$/.test(value)) return 0;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
}

/** The page window a queue link may carry. Anything malformed is the first page. */
export function resolvePagination(
  total: number,
  limit: number,
  offset: unknown,
): ApplicationPagination {
  const safeTotal = Number.isFinite(total) && total > 0 ? Math.floor(total) : 0;
  const safeLimit = Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : APPLICATION_PAGE_SIZE;
  const parsed =
    typeof offset === "number"
      ? offset
      : typeof offset === "string" && /^[0-9]+$/.test(offset)
        ? Number(offset)
        : 0;
  const safeOffset = Number.isSafeInteger(parsed) && parsed > 0 ? parsed : 0;
  const pages = safeTotal === 0 ? 1 : Math.ceil(safeTotal / safeLimit);
  const page = Math.floor(safeOffset / safeLimit) + 1;
  const outOfRange = safeTotal > 0 && safeOffset >= safeTotal;
  return {
    offset: safeOffset,
    limit: safeLimit,
    page,
    pages,
    total: safeTotal,
    hasPrevious: page > 1,
    hasNext: page < pages,
    from: safeTotal === 0 ? 0 : Math.min(safeOffset + 1, safeTotal),
    to: Math.min(safeOffset + safeLimit, safeTotal),
    outOfRange,
  };
}

/** The label of a stored decision state. */
export function describeApplicationStatus(status: ApplicationStatus): string {
  if (status === "pending") return "Pending review";
  if (status === "rejected") return "Rejected";
  return "Approved";
}

/**
 * Whether an application may still be rejected.
 *
 * Only a pending application is decidable. A decided application has no
 * reject control, so the browser cannot offer an action the API would refuse.
 */
export function canRejectApplication(status: ApplicationStatus): boolean {
  return status === "pending";
}

/** The queue link for one page of one filter. */
export function applicationQueueHref(
  status: ApplicationStatusFilter,
  offset: number,
): string {
  const query = new URLSearchParams();
  query.set("status", status);
  if (offset > 0) query.set("offset", String(offset));
  return `/admin/applications?${query.toString()}`;
}
