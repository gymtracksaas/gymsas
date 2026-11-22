import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import {
  DIRECTORY_CELL_UNAVAILABLE,
  DIRECTORY_EMPTY_BODY,
  DIRECTORY_EMPTY_HEADING,
  DIRECTORY_NO_MATCH_HEADING,
  DIRECTORY_TABLE_REGION_LABEL,
  DIRECTORY_UNAVAILABLE_BODY,
  DIRECTORY_UNAVAILABLE_HEADING,
  EMPTY_ORGANIZATION_DIRECTORY_FILTERS,
  describeDirectoryResultCount,
  describeDirectoryStateCopy,
  filterOrganizationDirectoryRows,
  hasActiveDirectoryFilters,
  isLifecycleStatusFilter,
  organizationDetailHref,
  resolveOrganizationDirectory,
  shouldOfferDirectoryFilters,
} from "./organization-directory.ts";

/**
 * Organization directory: the load states and the client-side search/status
 * filter.
 *
 * No network, no React: the table's decisions live in the module above so they
 * can be asserted directly. What is left in the component is rendering, and the
 * boundary rules that only a source scan can see are asserted at the bottom.
 *
 * The lifecycle badge is not described here any more: it is the segment-wide
 * badge, held in `_components/admin-badge.test.mjs`. The two assertions below
 * are only about how *this* screen reaches it.
 */

const UNSAFE_MESSAGE = "Gymtrack is temporarily unavailable. Try again shortly.";

function row(overrides = {}) {
  return {
    id: "org-1",
    name: "Casablanca Gym",
    slug: "casablanca-gym",
    status: "provisioning",
    timezone: "Africa/Casablanca",
    sites: "1 site",
    owner: { label: "Owner active", detail: null },
    setup: { label: "Ready to activate", ready: true, requirements: [] },
    detailIssue: null,
    ...overrides,
  };
}

function loaded(...rows) {
  return { kind: "loaded", rows };
}

function noFilters() {
  return EMPTY_ORGANIZATION_DIRECTORY_FILTERS;
}

function filters(query, status = "all") {
  return { query, status };
}

// ---------------------------------------------------------------------------
// Populated
// ---------------------------------------------------------------------------

test("a populated load renders every row and reports the total", () => {
  const rows = [
    row(),
    row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness", status: "active" }),
    row({ id: "org-3", name: "Tangier Club", slug: "tangier-club", status: "suspended" }),
  ];
  const view = resolveOrganizationDirectory(loaded(...rows), noFilters());

  assert.equal(view.kind, "results");
  assert.equal(view.kind === "results" && view.total, 3);
  assert.equal(view.kind === "results" && view.matched, 3);
  assert.deepEqual(
    view.kind === "results" ? view.rows.map((entry) => entry.id) : [],
    ["org-1", "org-2", "org-3"],
  );
  assert.equal(describeDirectoryStateCopy(view), null, "rows mean no state copy");
  assert.equal(describeDirectoryResultCount(view), "Showing all 3 organizations.");
});

test("a row keeps the timezone, slug and setup summary the API reported", () => {
  const view = resolveOrganizationDirectory(
    loaded(
      row({
        sites: "3 sites",
        owner: { label: "Invitation pending", detail: "owner@example.test" },
        setup: {
          label: "1 requirement left",
          ready: false,
          requirements: ["Add at least one site."],
        },
        detailIssue: "Some details are unavailable: Gymtrack is temporarily unavailable.",
      }),
    ),
    noFilters(),
  );

  assert.equal(view.kind === "results" && view.rows[0].timezone, "Africa/Casablanca");
  assert.equal(view.kind === "results" && view.rows[0].slug, "casablanca-gym");
  assert.equal(view.kind === "results" && view.rows[0].sites, "3 sites");
  assert.equal(view.kind === "results" && view.rows[0].owner?.label, "Invitation pending");
  assert.equal(
    view.kind === "results" && view.rows[0].owner?.detail,
    "owner@example.test",
  );
  assert.equal(view.kind === "results" && view.rows[0].setup?.label, "1 requirement left");
  assert.match(view.kind === "results" ? String(view.rows[0].detailIssue) : "", /unavailable/);
});

test("a summary the API did not report stays null so the table says unavailable", () => {
  const view = resolveOrganizationDirectory(
    loaded(row({ sites: null, owner: null, setup: null })),
    noFilters(),
  );
  const loaded_ = view.kind === "results" ? view.rows[0] : null;

  assert.equal(loaded_?.sites, null);
  assert.equal(loaded_?.owner, null);
  assert.equal(loaded_?.setup, null);
  // The table renders exactly this word for a null summary: never "0".
  assert.match(DIRECTORY_CELL_UNAVAILABLE, /unavailable/i);
  assert.equal(String(loaded_?.sites ?? DIRECTORY_CELL_UNAVAILABLE), "Unavailable");
});

// ---------------------------------------------------------------------------
// Empty
// ---------------------------------------------------------------------------

test("a successful empty response is the empty state, with a create action offered", () => {
  const view = resolveOrganizationDirectory(loaded(), noFilters());

  assert.equal(view.kind, "empty");
  assert.deepEqual(describeDirectoryStateCopy(view), {
    heading: DIRECTORY_EMPTY_HEADING,
    body: DIRECTORY_EMPTY_BODY,
  });
  assert.match(DIRECTORY_EMPTY_BODY, /empty organization list/);
  assert.equal(describeDirectoryResultCount(view), "Gymtrack returned 0 organizations.");
  assert.equal(
    shouldOfferDirectoryFilters(loaded(), view),
    false,
    "filtering zero organizations would imply there is something to narrow",
  );
  // The empty panel's own Create action is asserted in the source scan below.
});

// ---------------------------------------------------------------------------
// Unavailable — the outage must never look like an empty workspace
// ---------------------------------------------------------------------------

test("an unavailable load is the unavailable state, never the empty state", () => {
  const view = resolveOrganizationDirectory(
    { kind: "unavailable", message: UNSAFE_MESSAGE },
    noFilters(),
  );

  assert.equal(view.kind, "unavailable");
  assert.equal(view.kind === "unavailable" && view.message, UNSAFE_MESSAGE);
});

test("the unavailable copy is not the empty copy, in either direction", () => {
  const unavailable = resolveOrganizationDirectory(
    { kind: "unavailable", message: UNSAFE_MESSAGE },
    noFilters(),
  );
  const empty = resolveOrganizationDirectory(loaded(), noFilters());

  const unavailableCopy = describeDirectoryStateCopy(unavailable);
  const emptyCopy = describeDirectoryStateCopy(empty);

  assert.equal(unavailableCopy?.heading, DIRECTORY_UNAVAILABLE_HEADING);
  assert.equal(emptyCopy?.heading, DIRECTORY_EMPTY_HEADING);
  assert.notEqual(unavailableCopy?.heading, emptyCopy?.heading);
  assert.equal(unavailableCopy?.body.includes(DIRECTORY_EMPTY_HEADING), false);
  assert.equal(unavailableCopy?.body.includes("No organizations yet"), false);
  assert.equal(emptyCopy?.body.includes("temporarily unavailable"), false);
  assert.match(DIRECTORY_UNAVAILABLE_BODY, /not an empty workspace/);
});

test("a failed load is not downgraded by any filter combination", () => {
  for (const attempt of [
    noFilters(),
    filters("casablanca"),
    filters("", "active"),
    filters("zzz", "suspended"),
  ]) {
    const view = resolveOrganizationDirectory(
      { kind: "unavailable", message: UNSAFE_MESSAGE },
      attempt,
    );
    assert.equal(view.kind, "unavailable", `filters ${JSON.stringify(attempt)} hid an outage`);
    assert.equal(describeDirectoryStateCopy(view)?.heading, DIRECTORY_UNAVAILABLE_HEADING);
  }
  assert.equal(describeDirectoryResultCount(
    resolveOrganizationDirectory({ kind: "unavailable", message: UNSAFE_MESSAGE }, noFilters()),
  ), "Organizations could not be loaded.");
});

// ---------------------------------------------------------------------------
// The lifecycle badge is the shared one
// ---------------------------------------------------------------------------

test("this screen shows the lifecycle status through the segment-wide badge", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));

  assert.match(
    table,
    /<LifecycleStatusBadge status=\{row\.status\} \/>/,
    "the list must draw the same badge the organization page draws",
  );
  // The badge vocabulary is not restated here; it belongs to the Admin segment.
  assert.equal(
    /describeLifecycleBadge|LIFECYCLE_BADGES|badgeClassName/.test(table),
    false,
    "the list must not keep a second lifecycle vocabulary",
  );
  assert.equal(
    /describeLifecycleBadge|LIFECYCLE_BADGES|badgeClassName/.test(
      readSource("organization-directory.ts"),
    ),
    false,
    "the list's model must not keep a second lifecycle vocabulary either",
  );
});

// ---------------------------------------------------------------------------
// Search and lifecycle filter
// ---------------------------------------------------------------------------

test("search matches the organization name, case-insensitively", () => {
  const rows = [row(), row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness" })];

  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("casablanca")).map((entry) => entry.id),
    ["org-1"],
  );
  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("RABAT")).map((entry) => entry.id),
    ["org-2"],
  );
});

test("search matches the slug as well as the name, and ignores surrounding space", () => {
  const rows = [row(), row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness" })];

  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("  rabat-fitness  ")).map((entry) => entry.id),
    ["org-2"],
  );
  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("fitness")).map((entry) => entry.id),
    ["org-2"],
  );
});

test("an empty query keeps every row", () => {
  const rows = [row(), row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness" })];
  assert.equal(filterOrganizationDirectoryRows(rows, filters("")).length, 2);
  assert.equal(filterOrganizationDirectoryRows(rows, filters("   ")).length, 2);
});

test("a search that matches nothing is the no-match state, not the empty state", () => {
  const rows = [row(), row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness" })];
  const view = resolveOrganizationDirectory(loaded(...rows), filters("marrakech"));

  assert.equal(view.kind, "no_match");
  assert.equal(view.kind === "no_match" && view.total, 2, "the loaded total is preserved");
  assert.equal(describeDirectoryStateCopy(view)?.heading, DIRECTORY_NO_MATCH_HEADING);
  assert.match(String(describeDirectoryStateCopy(view)?.body), /loaded 2/);
  assert.equal(describeDirectoryResultCount(view), "Showing 0 of 2 organizations.");
  assert.equal(
    shouldOfferDirectoryFilters(loaded(...rows), view),
    true,
    "the Admin must still be able to clear their own filters",
  );
});

test("the lifecycle filter keeps only the selected status, and 'all' keeps everything", () => {
  const rows = [
    row({ id: "org-1", status: "provisioning" }),
    row({ id: "org-2", status: "active" }),
    row({ id: "org-3", status: "active" }),
    row({ id: "org-4", status: "suspended" }),
  ];

  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("", "active")).map((entry) => entry.id),
    ["org-2", "org-3"],
  );
  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("", "suspended")).map((entry) => entry.id),
    ["org-4"],
  );
  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("", "provisioning")).map((entry) => entry.id),
    ["org-1"],
  );
  assert.equal(filterOrganizationDirectoryRows(rows, filters("", "all")).length, 4);
});

test("search and lifecycle filter combine", () => {
  const rows = [
    row({ id: "org-1", name: "Casablanca Gym", status: "provisioning" }),
    row({ id: "org-2", name: "Casablanca Combat", slug: "casablanca-combat", status: "active" }),
    row({ id: "org-3", name: "Rabat Fitness", slug: "rabat-fitness", status: "active" }),
  ];

  assert.deepEqual(
    filterOrganizationDirectoryRows(rows, filters("casablanca", "active")).map(
      (entry) => entry.id,
    ),
    ["org-2"],
  );
});

test("an unrecognised status filter degrades to 'all' rather than hiding data", () => {
  const rows = [row({ id: "org-1" }), row({ id: "org-2", status: "active" })];
  const forged = { query: "", status: "retired" };

  assert.equal(isLifecycleStatusFilter("retired"), false);
  assert.equal(filterOrganizationDirectoryRows(rows, forged).length, 2);
  assert.equal(hasActiveDirectoryFilters(forged), false);
});

test("active filters are reported so the clear action can be enabled", () => {
  assert.equal(hasActiveDirectoryFilters(noFilters()), false);
  assert.equal(hasActiveDirectoryFilters(filters("  ")), false);
  assert.equal(hasActiveDirectoryFilters(filters("casablanca")), true);
  assert.equal(hasActiveDirectoryFilters(filters("", "active")), true);
});

// ---------------------------------------------------------------------------
// Detail navigation
// ---------------------------------------------------------------------------

test("every organization resolves the Admin-owned detail path, encoded", () => {
  assert.equal(organizationDetailHref("org-1"), "/admin/organizations/org-1");
  assert.equal(
    organizationDetailHref("a/b?c=d#e"),
    "/admin/organizations/a%2Fb%3Fc%3Dd%23e",
    "an id must never be able to escape the detail route",
  );
});

// ---------------------------------------------------------------------------
// Source scan: the rendering boundary the unit tests cannot reach
// ---------------------------------------------------------------------------

const COMPONENTS_DIR = fileURLToPath(new URL("./", import.meta.url));

function readSource(relativePath) {
  return readFileSync(new URL(relativePath, `file://${COMPONENTS_DIR}`), "utf8");
}

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

test("the wide table scrolls inside its own region, and that region is reachable", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));

  // Measured at 375px: the table is 980px wide in a 341px column, so the page
  // itself does not overflow and the Lifecycle column is still the second one on
  // screen. Timezone, Sites, Owner, Setup and the row's "Manage" link sit to the
  // right of it.
  assert.match(table, /className="overflow-x-auto"/, "the scroll must stay inside the card");
  assert.match(table, /min-w-\[980px\]/, "the table keeps its desktop width");

  // The container is a named landmark that owns the horizontal scroll, but it is
  // deliberately NOT a tab stop: `tabIndex={0}` on a non-interactive div reports
  // as a non-compliant interactive element (Sonar typescript:S6845) and adds a
  // focus stop that activates nothing. Real keyboard reachability comes from the
  // row anchors asserted below — a browser scrolls a focused descendant into
  // view, so tabbing onto a link reveals the columns to its left.
  assert.match(
    table,
    /className="overflow-x-auto"\s*\n\s*role="region"/,
    "the scroll container must stay a named region",
  );
  assert.equal(
    /tabIndex/.test(table),
    false,
    "a non-interactive region must not be given a tab stop",
  );
  assert.match(
    table,
    /aria-label=\{DIRECTORY_TABLE_REGION_LABEL\}/,
    "the region must say what is off screen",
  );
  // The label is copy, so it lives with the other directory strings.
  assert.match(DIRECTORY_TABLE_REGION_LABEL, /scroll sideways/i);
});

test("the table renders a real anchor to the detail page for every row", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));

  // A `next/link` anchor is focusable and keyboard-activatable; the row's
  // organization name is the primary one, so the path is discoverable by reading
  // the row rather than by hunting for an action at the end of it.
  const anchors = table.match(/<Link[\s\S]*?href=\{organizationDetailHref\(row\.id\)\}/g) ?? [];
  assert.ok(
    anchors.length >= 2,
    `expected a name link and a detail action, found ${anchors.length}`,
  );
  assert.match(
    table,
    /href=\{organizationDetailHref\(row\.id\)\}[\s\S]{0,200}\{row\.name\}/,
    "the row's primary link is its name, so the path is discoverable by reading the row",
  );
});

test("the table reaches no server-only module and never sends a query", () => {
  const table = readSource("organization-directory-table.tsx");

  assert.equal(/from "@\/lib\/api\//.test(table), false, "the table must not import the Admin API");
  assert.equal(/from "@\/lib\/supabase/.test(table), false);
  assert.equal(/NEXT_PUBLIC_API_URL/.test(table), false, "no server-side search or API call");
  assert.equal(/Authorization\s*[:=]/.test(table), false);
  assert.equal(/\.from\(/.test(table), false, "no Supabase query from the browser");
  assert.equal(/^\s*["']use client["']/.test(table), true, "the table owns client state");
});

test("the table has no lifecycle input, so the browser cannot pick a status", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));
  assert.equal(/name="status"/.test(table), false);
  assert.equal(/<form/.test(table), false, "the filters are local state, never a submission");
  assert.equal(
    /row\.status/.test(table.replace(/<LifecycleStatusBadge status=\{row\.status\} \/>/, "")),
    false,
    "the status is only ever displayed, never read back as a control value",
  );
});

test("the server projection forwards an unavailable load instead of an empty row set", () => {
  const load = stripComments(readSource("organization-directory-load.ts"));

  assert.match(load, /state\.kind === "unavailable"/);
  assert.match(load, /state\.kind === "unavailable"\) return state/);
  assert.equal(
    /kind: "unavailable"[\s\S]{0,200}(rows:\s*\[\]|length === 0)/.test(load),
    false,
    "an unavailable load must not be turned into zero rows",
  );
  // The row vocabulary comes from the API's own helpers, so no business rule is
  // restated in the web layer.
  for (const helper of [
    "describeAdminOwnerState",
    "describeAdminSetupState",
    "describeAdminSiteState",
  ]) {
    assert.match(load, new RegExp(`${helper}\\(`), `${helper} must fill the row`);
  }
});

test("the list page stays a server component that only passes the load outcome", () => {
  const page = readSource("../page.tsx");
  const code = stripComments(page);

  assert.equal(/^\s*["']use client["']/.test(page), false);
  assert.match(code, /loadOrganizationDirectory\(page\)/);
  assert.match(code, /<OrganizationDirectory load=\{load\} \/>/);
  // The empty-vs-unavailable decision cannot live here any more.
  assert.equal(/DIRECTORY_EMPTY_HEADING|No organizations yet/.test(code), false);
  assert.equal(/DIRECTORY_UNAVAILABLE_HEADING/.test(code), false);
});
