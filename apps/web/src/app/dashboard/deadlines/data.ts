import { createCustomerApiRequester, requestCustomerApi } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { canViewDeadlines, deadlineExport, deadlineList, lateRanges, renewalEnds, type DeadlineView, type LateRange, type RenewalEnd } from "./contracts";

export const DEADLINES_PATH = "/dashboard/deadlines";
export const DEADLINE_PAGE_SIZE = 25;

export type DeadlineSearch = Record<string, string | string[] | undefined>;
export type DeadlineFilters = { view: DeadlineView; siteId?: string; late?: LateRange; ends?: RenewalEnd };

const earlierViews: Record<string, DeadlineFilters> = {
  today: { view: "renewal", ends: "today" },
  upcoming: { view: "renewal", ends: "soon" },
  expired: { view: "renewal", ends: "ended" },
  overdue: { view: "unpaid" },
};

export function deadlineFilters(params: DeadlineSearch): DeadlineFilters | null {
  const { view = "renewal", siteId, late, ends } = params;
  if (typeof view !== "string" || (siteId !== undefined && typeof siteId !== "string")) return null;
  const site = siteId ? { siteId } : {};
  if (Object.hasOwn(earlierViews, view)) return late || ends ? null : { ...earlierViews[view], ...site };
  const range = lateRanges.find(({ key }) => key === late)?.key;
  const end = renewalEnds.find(({ key }) => key === ends)?.key;
  if ((late && !range) || (ends && !end)) return null;
  if (view === "unpaid" && !end) return { view, ...site, ...(range ? { late: range } : {}) };
  if (view === "renewal" && !range) return { view, ...site, ...(end ? { ends: end } : {}) };
  return null;
}

function filterQuery(filters: DeadlineFilters) {
  const query = new URLSearchParams({ view: filters.view });
  if (filters.siteId) query.set("siteId", filters.siteId);
  if (filters.late) query.set("late", filters.late);
  if (filters.ends) query.set("ends", filters.ends);
  return query;
}

const owner = (organization: MeContextOrganization) => organization.role === "owner";

export function listDeadlines(organizationId: string, filters: DeadlineFilters, offset: number, limit = DEADLINE_PAGE_SIZE, request = createCustomerApiRequester()) {
  const query = filterQuery(filters);
  query.set("limit", String(limit));
  query.set("offset", String(offset));
  return request({
    path: `/membership-deadlines?${query}`,
    organizationId,
    validateResponse: deadlineList,
    authorizeOrganization: canViewDeadlines,
  });
}

export function exportDeadlines(organizationId: string, filters: DeadlineFilters, signal: AbortSignal) {
  return requestCustomerApi({
    path: `/membership-deadlines/export?${filterQuery(filters)}`,
    organizationId,
    deadlineCsvSignal: signal,
    validateResponse: deadlineExport,
    authorizeOrganization: owner,
  });
}

export function deadlinesHref(organizationId: string, filters: DeadlineFilters, offset = 0) {
  const query = filterQuery(filters);
  query.set("organization", organizationId);
  if (offset) query.set("offset", String(offset));
  return `${DEADLINES_PATH}?${query}`;
}

export function deadlineExportHref(organizationId: string, filters: DeadlineFilters) {
  const query = filterQuery(filters);
  query.set("organization", organizationId);
  return `${DEADLINES_PATH}/export?${query}`;
}
