import type { OrganizationStatus } from "@/lib/api/admin";
import type { GymSubscriptionDirectoryFilter, GymSubscriptionState } from "@/lib/api/admin-subscriptions";

/** Route prefix of the Admin-owned detail page. Its page is owned separately. */
export const ORGANIZATION_DETAIL_PATH_PREFIX = "/admin/organizations";

/** Detail path for one organization, encoded so an id can never escape it. */
export function organizationDetailHref(organizationId: string): string {
  return `${ORGANIZATION_DETAIL_PATH_PREFIX}/${encodeURIComponent(organizationId)}`;
}

export function preparedImportHref(organizationId: string): string {
  return `${organizationDetailHref(organizationId)}/import`;
}

// ---------------------------------------------------------------------------
// Row projection
//
// A row is the presentation data of one organization's overview. `null` in a
// summary column means "Gymtrack did not report this", which the table renders
// as an explicit unavailable cell — never as a zero.
// ---------------------------------------------------------------------------

export interface OrganizationDirectoryRow {
  readonly id: string;
  readonly name: string;
  readonly slug: string;
  readonly status: OrganizationStatus;
  readonly timezone: string;
  /** `null` when the site list could not be loaded for this row. */
  readonly sites: string | null;
  /** `null` when readiness or invitations could not be loaded for this row. */
  readonly owner: { readonly label: string; readonly detail: string | null } | null;
  /** `null` when readiness could not be loaded for this row. */
  readonly setup: {
    readonly label: string;
    readonly ready: boolean;
    readonly requirements: readonly string[];
  } | null;
  readonly plan?: {
    readonly name: string;
    readonly state: GymSubscriptionState;
    readonly trial: boolean;
  } | null;
  readonly membersUsed?: string | null;
  readonly lastActivity?: string | null;
  readonly endDate?: string | null;
  readonly detailIssue: string | null;
}

/** Cell copy for a summary the API did not report. Never blank, never "0". */
export const DIRECTORY_CELL_UNAVAILABLE = "Unavailable";

// ---------------------------------------------------------------------------
// Directory URL
// ---------------------------------------------------------------------------

export type LifecycleStatusFilter = "all" | OrganizationStatus;
export type SubscriptionDirectoryFilter = "all" | GymSubscriptionDirectoryFilter;

export interface OrganizationDirectoryFilters {
  readonly query: string;
  readonly status: LifecycleStatusFilter;
  readonly subscription?: SubscriptionDirectoryFilter;
}

export const EMPTY_ORGANIZATION_DIRECTORY_FILTERS: OrganizationDirectoryFilters = {
  query: "",
  status: "all",
};

export const DIRECTORY_SEARCH_MAX_LENGTH = 150;

export type OrganizationDirectoryRequest = OrganizationDirectoryFilters & {
  readonly page: number;
};

const VALID_SUBSCRIPTION_FILTERS = new Set<string>([
  "all", "trial", "active", "ending_soon", "expired", "suspended",
]);

export function parseOrganizationDirectoryRequest(
  params: Record<string, string | string[] | undefined>,
): OrganizationDirectoryRequest | null {
  const { page: rawPage, query = "", status = "all", subscription = "all" } = params;
  const page = rawPage === undefined
    ? 1
    : typeof rawPage === "string" && /^[1-9][0-9]*$/.test(rawPage)
      ? Number(rawPage)
      : Number.NaN;
  if (!Number.isSafeInteger(page) || page < 1 || page > 5001) return null;
  if (typeof query !== "string" || query.length > DIRECTORY_SEARCH_MAX_LENGTH || query.includes("\0")) {
    return null;
  }
  if (status !== "all" && status !== "provisioning" && status !== "active" && status !== "suspended") {
    return null;
  }
  if (typeof subscription !== "string" || !VALID_SUBSCRIPTION_FILTERS.has(subscription)) {
    return null;
  }
  return {
    page,
    query: query.trim(),
    status,
    ...(subscription !== "all" ? { subscription: subscription as SubscriptionDirectoryFilter } : {}),
  };
}

export function organizationDirectoryHref({ page, query, status, subscription = "all" }: OrganizationDirectoryRequest): string {
  const params = new URLSearchParams();
  if (page > 1) params.set("page", String(page));
  if (query) params.set("query", query);
  if (status !== "all") params.set("status", status);
  if (subscription !== "all") params.set("subscription", subscription);
  return params.size ? `${ORGANIZATION_DETAIL_PATH_PREFIX}?${params}` : ORGANIZATION_DETAIL_PATH_PREFIX;
}

export function hasActiveDirectoryFilters({ query, status, subscription = "all" }: OrganizationDirectoryFilters): boolean {
  return query.length > 0 || status !== "all" || subscription !== "all";
}

// ---------------------------------------------------------------------------
// Load states
// ---------------------------------------------------------------------------

export type OrganizationDirectoryLoad =
  | { readonly kind: "unavailable"; readonly message: string }
  | {
      readonly kind: "loaded";
      readonly rows: readonly OrganizationDirectoryRow[];
      readonly page: number;
      readonly hasMore: boolean;
    };

export type OrganizationDirectoryView =
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "empty" }
  | { readonly kind: "no_match" }
  | { readonly kind: "empty_page" }
  | { readonly kind: "results"; readonly rows: readonly OrganizationDirectoryRow[] };

export function resolveOrganizationDirectory(
  load: OrganizationDirectoryLoad,
  filters: OrganizationDirectoryFilters,
): OrganizationDirectoryView {
  if (load.kind === "unavailable") return load;
  if (load.rows.length > 0) return { kind: "results", rows: load.rows };
  if (load.page > 1) return { kind: "empty_page" };
  return { kind: hasActiveDirectoryFilters(filters) ? "no_match" : "empty" };
}

// ---------------------------------------------------------------------------
// Copy
//
// Each non-result state owns its own heading, so the empty-state copy can never
// be shown for a failed load: the table looks the copy up by `kind`.
// ---------------------------------------------------------------------------

export const DIRECTORY_EMPTY_HEADING = "No organizations yet";
export const DIRECTORY_EMPTY_BODY =
  "Gymtrack returned an empty organization list. Create an organization to start onboarding a gym.";

export const DIRECTORY_UNAVAILABLE_HEADING = "Organizations could not be loaded";
const DIRECTORY_UNAVAILABLE_BODY =
  "Gymtrack did not return the Admin organization data, so no result is being shown. This is not an empty workspace.";

export const DIRECTORY_NO_MATCH_HEADING = "No organizations match these filters";
const DIRECTORY_NO_MATCH_BODY =
  "Clear the search or the lifecycle filter to broaden your results.";

export const DIRECTORY_RETRY_LABEL = "Retry";
export const DIRECTORY_CLEAR_FILTERS_LABEL = "Clear search and filter";

/**
 * Accessible name for the horizontally scrollable table region.
 *
 * It states the fact a person cannot see: the table is wider than a narrow
 * screen and there is more to the right. Kept next to the other directory copy
 * so the wording is one string rather than prose inside the table component.
 */
export const DIRECTORY_TABLE_REGION_LABEL =
  "Organizations table. Scroll sideways for timezone, sites, owner, setup and the open link.";

/** Heading and body for a non-result state, or `null` when rows are shown. */
export function describeDirectoryStateCopy(
  view: OrganizationDirectoryView,
): { readonly heading: string; readonly body: string } | null {
  if (view.kind === "empty") {
    return { heading: DIRECTORY_EMPTY_HEADING, body: DIRECTORY_EMPTY_BODY };
  }
  if (view.kind === "unavailable") {
    return { heading: DIRECTORY_UNAVAILABLE_HEADING, body: DIRECTORY_UNAVAILABLE_BODY };
  }
  if (view.kind === "no_match") {
    return { heading: DIRECTORY_NO_MATCH_HEADING, body: DIRECTORY_NO_MATCH_BODY };
  }
  if (view.kind === "empty_page") {
    return { heading: "No organizations on this page", body: "Go back to an earlier page." };
  }
  return null;
}

export function describeDirectoryResultCount(view: OrganizationDirectoryView): string {
  if (view.kind === "results") {
    const count = view.rows.length;
    return `Showing ${count} ${count === 1 ? "organization" : "organizations"} on this page.`;
  }
  if (view.kind === "no_match") return "Showing 0 matching organizations.";
  if (view.kind === "empty") return "Gymtrack returned 0 organizations.";
  if (view.kind === "empty_page") return "Showing 0 organizations on this page.";
  return "Organizations could not be loaded.";
}
