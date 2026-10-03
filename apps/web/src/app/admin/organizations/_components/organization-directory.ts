import type { OrganizationStatus } from "@/lib/api/admin";

/**
 * Organization directory model (GYM-32) — the part of the list screen that is
 * pure, and therefore the only part the unit-test runner can reach.
 *
 * Two rules shape this module.
 *
 * 1. **It depends on nothing but a type.** The table is a Client Component
 *    because search and status filtering are local to the already-loaded
 *    dataset, and `lib/api/admin.ts` transitively pulls the server-only
 *    transport into a client bundle. `lib/api/admin-invitation-link.ts` set the
 *    same precedent. The server-side projection that fills a row lives in
 *    `organization-directory-load.ts`.
 * 2. **"Unavailable" and "empty" are different answers.** The load/filter
 *    decision lives here so that the invariant "a failed load is never rendered
 *    as an empty list" is a tested function instead of an untestable Server
 *    Component branch.
 *
 * Nothing here searches, paginates or invents a rule the API owns: it filters an
 * array that Gymtrack already returned.
 */

/** Route prefix of the Admin-owned detail page. Its page is owned separately. */
export const ORGANIZATION_DETAIL_PATH_PREFIX = "/admin/organizations";

/** Detail path for one organization, encoded so an id can never escape it. */
export function organizationDetailHref(organizationId: string): string {
  return `${ORGANIZATION_DETAIL_PATH_PREFIX}/${encodeURIComponent(organizationId)}`;
}

// ---------------------------------------------------------------------------
// Lifecycle presentation
//
// `describeLifecycleBadge` is the single vocabulary for a lifecycle badge on
// this screen. A badge always carries a word **and** a glyph alongside its
// colour, so status is never conveyed by colour alone.
// ---------------------------------------------------------------------------

export interface LifecycleBadge {
  /** Human label, identical to `formatAdminLifecycleStatus`. */
  readonly label: string;
  /** Decorative glyph paired with the label so the badge is not colour-only. */
  readonly icon: string;
  /** Tailwind classes for the pill. Colour is a reinforcement, not the signal. */
  readonly badgeClassName: string;
  /** Plain-language meaning, used as the badge's accessible description. */
  readonly description: string;
}

/**
 * Total by construction: a new lifecycle status cannot be added to the API
 * vocabulary without this file failing to compile, so a badge can never be
 * missing for a status the Admin can see.
 */
const LIFECYCLE_BADGES: Readonly<Record<OrganizationStatus, LifecycleBadge>> = {
  provisioning: {
    label: "Provisioning",
    icon: "◐",
    badgeClassName: "border-amber-700 bg-amber-950 text-amber-100",
    description:
      "Onboarding in progress. Gymtrack activates it once every setup requirement is met.",
  },
  active: {
    label: "Active",
    icon: "●",
    badgeClassName: "border-emerald-700 bg-emerald-950 text-emerald-100",
    description: "Setup is complete and the organization is open for members.",
  },
  suspended: {
    label: "Suspended",
    icon: "■",
    badgeClassName: "border-rose-700 bg-rose-950 text-rose-100",
    description: "Access is closed. Data and Owner membership are kept.",
  },
};

export function describeLifecycleBadge(status: OrganizationStatus): LifecycleBadge {
  return LIFECYCLE_BADGES[status];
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
  /** Safe note that part of this row could not be loaded. */
  readonly detailIssue: string | null;
}

/** Cell copy for a summary the API did not report. Never blank, never "0". */
export const DIRECTORY_CELL_UNAVAILABLE = "Unavailable";

// ---------------------------------------------------------------------------
// Client-side search and status filtering
// ---------------------------------------------------------------------------

export type LifecycleStatusFilter = "all" | OrganizationStatus;

export interface OrganizationDirectoryFilters {
  readonly query: string;
  readonly status: LifecycleStatusFilter;
}

export const EMPTY_ORGANIZATION_DIRECTORY_FILTERS: OrganizationDirectoryFilters = {
  query: "",
  status: "all",
};

/** Narrow an untrusted filter value; anything unknown is treated as "all". */
export function isLifecycleStatusFilter(value: unknown): value is LifecycleStatusFilter {
  return (
    value === "all" ||
    value === "provisioning" ||
    value === "active" ||
    value === "suspended"
  );
}

export function normalizeDirectoryQuery(value: unknown): string {
  return typeof value === "string" ? value.trim().toLowerCase() : "";
}

/** Name or slug contains the query. An empty query matches everything. */
export function matchesOrganizationQuery(
  row: OrganizationDirectoryRow,
  query: string,
): boolean {
  const needle = normalizeDirectoryQuery(query);
  if (needle.length === 0) return true;
  return (
    normalizeDirectoryQuery(row.name).includes(needle) ||
    normalizeDirectoryQuery(row.slug).includes(needle)
  );
}

export function matchesOrganizationStatus(
  row: OrganizationDirectoryRow,
  status: LifecycleStatusFilter,
): boolean {
  return status === "all" || row.status === status;
}

export function filterOrganizationDirectoryRows(
  rows: readonly OrganizationDirectoryRow[],
  filters: OrganizationDirectoryFilters,
): readonly OrganizationDirectoryRow[] {
  // An unrecognised status must not silently hide the whole workspace, so it
  // degrades to "all" rather than matching nothing.
  const status = isLifecycleStatusFilter(filters.status) ? filters.status : "all";
  return rows.filter(
    (row) =>
      matchesOrganizationStatus(row, status) && matchesOrganizationQuery(row, filters.query),
  );
}

export function hasActiveDirectoryFilters(
  filters: OrganizationDirectoryFilters,
): boolean {
  return (
    normalizeDirectoryQuery(filters.query).length > 0 ||
    (isLifecycleStatusFilter(filters.status) && filters.status !== "all")
  );
}

// ---------------------------------------------------------------------------
// Load states
// ---------------------------------------------------------------------------

/** What the server render resolved: a usable row set, or a safe reason it has none. */
export type OrganizationDirectoryLoad =
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "loaded"; readonly rows: readonly OrganizationDirectoryRow[] };

/**
 * The four states the screen can be in. `empty` means Gymtrack answered with
 * zero organizations; `no_match` means it answered with organizations and the
 * Admin's own filters hid them; `unavailable` means there is no answer at all.
 */
export type OrganizationDirectoryView =
  | { readonly kind: "unavailable"; readonly message: string }
  | { readonly kind: "empty" }
  | { readonly kind: "no_match"; readonly total: number }
  | {
      readonly kind: "results";
      readonly total: number;
      readonly matched: number;
      readonly rows: readonly OrganizationDirectoryRow[];
    };

export function resolveOrganizationDirectory(
  load: OrganizationDirectoryLoad,
  filters: OrganizationDirectoryFilters,
): OrganizationDirectoryView {
  // Checked first and returned unchanged: an outage is never downgraded to the
  // empty state, whatever the filters say.
  if (load.kind === "unavailable") {
    return { kind: "unavailable", message: load.message };
  }
  if (load.rows.length === 0) return { kind: "empty" };

  const rows = filterOrganizationDirectoryRows(load.rows, filters);
  if (rows.length === 0) return { kind: "no_match", total: load.rows.length };
  return { kind: "results", total: load.rows.length, matched: rows.length, rows };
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
export const DIRECTORY_UNAVAILABLE_BODY =
  "Gymtrack did not return the Admin organization data, so no result is being shown. This is not an empty workspace.";

export const DIRECTORY_NO_MATCH_HEADING = "No organizations match these filters";
export const DIRECTORY_NO_MATCH_BODY =
  "Clear the search or the lifecycle filter to see the loaded organizations again.";

export const DIRECTORY_RETRY_LABEL = "Retry";
export const DIRECTORY_CLEAR_FILTERS_LABEL = "Clear search and filter";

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
    return {
      heading: DIRECTORY_NO_MATCH_HEADING,
      body: `${DIRECTORY_NO_MATCH_BODY} Gymtrack loaded ${view.total}.`,
    };
  }
  return null;
}

/**
 * Sentence for the live region. Every state has one, so the region is never
 * blank and the filter's effect is announced rather than only shown.
 */
export function describeDirectoryResultCount(view: OrganizationDirectoryView): string {
  if (view.kind === "results") {
    return view.matched === view.total
      ? `Showing all ${view.total} organizations.`
      : `Showing ${view.matched} of ${view.total} organizations.`;
  }
  if (view.kind === "no_match") {
    return `Showing 0 of ${view.total} organizations.`;
  }
  if (view.kind === "empty") return "Gymtrack returned 0 organizations.";
  return "Organizations could not be loaded.";
}

/**
 * Should the search and lifecycle filter be offered?
 *
 * Only when Gymtrack answered with at least one organization: filtering an
 * empty list would imply there is something to narrow down.
 */
export function shouldOfferDirectoryFilters(
  load: OrganizationDirectoryLoad,
  view: OrganizationDirectoryView,
): boolean {
  return load.kind === "loaded" && view.kind !== "empty";
}