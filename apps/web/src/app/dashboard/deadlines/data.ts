import { createCustomerApiRequester, requestCustomerApi } from "@/lib/api/customer-api";
import type { MeContextOrganization } from "@/lib/api/me-context";
import { canViewDeadlines, deadlineExport, deadlinePage, type DeadlineView } from "./contracts";

export const DEADLINES_PATH = "/dashboard/deadlines";
export const DEADLINE_PAGE_SIZE = 25;

export type DeadlineSearch = Record<string, string | string[] | undefined>;
type Filters = { view: DeadlineView; siteId?: string };

export function deadlineFilters(params: DeadlineSearch): Filters | null {
  const view = params.view ?? "today";
  if (view !== "today" && view !== "upcoming" && view !== "overdue" && view !== "expired") return null;
  if (params.siteId !== undefined && typeof params.siteId !== "string") return null;
  return { view, siteId: params.siteId || undefined };
}

function filterQuery(filters: Filters) {
  const query = new URLSearchParams({ view: filters.view });
  if (filters.siteId) query.set("siteId", filters.siteId);
  return query;
}

const owner = (organization: MeContextOrganization) => organization.role === "owner";

export function listDeadlines(organizationId: string, filters: Filters, offset: number, limit = DEADLINE_PAGE_SIZE, request = createCustomerApiRequester()) {
  const query = filterQuery(filters);
  query.set("limit", String(limit));
  query.set("offset", String(offset));
  return request({
    path: `/membership-deadlines?${query}`,
    organizationId,
    validateResponse: deadlinePage,
    authorizeOrganization: canViewDeadlines,
  });
}

export function exportDeadlines(organizationId: string, filters: Filters, signal: AbortSignal) {
  return requestCustomerApi({
    path: `/membership-deadlines/export?${filterQuery(filters)}`,
    organizationId,
    deadlineCsvSignal: signal,
    validateResponse: deadlineExport,
    authorizeOrganization: owner,
  });
}

export function deadlinesHref(organizationId: string, filters: Filters, offset = 0) {
  const query = filterQuery(filters);
  query.set("organization", organizationId);
  if (offset) query.set("offset", String(offset));
  return `${DEADLINES_PATH}?${query}`;
}

export function deadlineExportHref(organizationId: string, filters: Filters) {
  const query = filterQuery(filters);
  query.set("organization", organizationId);
  return `${DEADLINES_PATH}/export?${query}`;
}
