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
  hasActiveDirectoryFilters,
  organizationDirectoryHref,
  parseOrganizationDirectoryRequest,
  organizationDetailHref,
  resolveOrganizationDirectory,
} from "./organization-directory.ts";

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
  return { kind: "loaded", rows, page: 1, hasMore: false };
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

test("a populated load shows the rows and count for that page", () => {
  const rows = [
    row(),
    row({ id: "org-2", name: "Rabat Fitness", slug: "rabat-fitness", status: "active" }),
    row({ id: "org-3", name: "Tangier Club", slug: "tangier-club", status: "suspended" }),
  ];
  const view = resolveOrganizationDirectory(loaded(...rows), noFilters());

  assert.equal(view.kind, "results");
  assert.deepEqual(
    view.kind === "results" ? view.rows.map((entry) => entry.id) : [],
    ["org-1", "org-2", "org-3"],
  );
  assert.equal(describeDirectoryStateCopy(view), null, "rows mean no state copy");
  assert.equal(describeDirectoryResultCount(view), "Showing 3 organizations on this page.");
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

test("directory links retain both filters and encode search text across pages", () => {
  const request = parseOrganizationDirectoryRequest({
    page: "2",
    query: "  Rabat & Co + 100%  ",
    status: "active",
  });
  assert.deepEqual(request, { page: 2, query: "Rabat & Co + 100%", status: "active" });
  const href = organizationDirectoryHref({ ...request, page: 3 });
  const url = new URL(href, "https://gymtrack.example");
  assert.equal(url.pathname, "/admin/organizations");
  assert.deepEqual(
    parseOrganizationDirectoryRequest(Object.fromEntries(url.searchParams)),
    { ...request, page: 3 },
  );
  assert.equal(organizationDirectoryHref({ ...request, page: 1 }), "/admin/organizations?query=Rabat+%26+Co+%2B+100%25&status=active");
  assert.deepEqual(parseOrganizationDirectoryRequest({}), { page: 1, ...noFilters() });
  assert.deepEqual(
    parseOrganizationDirectoryRequest({ page: "5001" }),
    { page: 5001, ...noFilters() },
    "the last API page must stay reachable from a directory link",
  );
});

test("invalid and duplicate URL inputs are rejected before making an API call", () => {
  for (const params of [
    { page: "0" }, { page: "5002" }, { page: ["1", "2"] }, { status: "unknown" },
    { status: ["active", "suspended"] }, { query: ["one", "two"] },
    { query: "x".repeat(151) }, { query: "x\0y" },
  ]) {
    assert.equal(parseOrganizationDirectoryRequest(params), null);
  }
});

test("the table displays the API's filtered rows without applying another local filter", () => {
  const matched = row({ name: "Rabat Gym", status: "suspended" });
  const applied = filters("RABAT", "suspended");
  assert.deepEqual(resolveOrganizationDirectory(loaded(matched), applied), {
    kind: "results",
    rows: [matched],
  });
  assert.equal(hasActiveDirectoryFilters(applied), true);
  assert.equal(hasActiveDirectoryFilters(noFilters()), false);
});

test("an empty filtered response and a page past the end have distinct empty states", () => {
  const applied = filters("missing", "suspended");
  const noMatch = resolveOrganizationDirectory(loaded(), applied);
  assert.equal(noMatch.kind, "no_match");
  assert.equal(describeDirectoryStateCopy(noMatch)?.heading, DIRECTORY_NO_MATCH_HEADING);
  assert.equal(describeDirectoryResultCount(noMatch), "Showing 0 matching organizations.");

  const emptyPage = resolveOrganizationDirectory({ ...loaded(), page: 2 }, applied);
  assert.equal(emptyPage.kind, "empty_page");
  assert.equal(describeDirectoryResultCount(emptyPage), "Showing 0 organizations on this page.");
});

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

test("row and pagination links never prefetch a dynamic detail render", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));
  const page = stripComments(readSource("../page.tsx"));

  for (const source of [table, page]) {
    for (const anchor of source.matchAll(/<Link[\s\S]*?>/g)) {
      if (/href=\{organizationDetailHref|organizationDirectoryHref/.test(anchor[0])) {
        assert.match(
          anchor[0],
          /prefetch=\{false\}/,
          "a row or pagination link must not speculatively render across _rsc",
        );
      }
    }
  }
});

test("the filter form navigates to the directory without submitting a page or mutating lifecycle", () => {
  const table = stripComments(readSource("organization-directory-table.tsx"));
  assert.doesNotMatch(table, /^\s*["']use client["']/);
  assert.doesNotMatch(table, /from "@\/lib\/(?:api|supabase)/);
  assert.match(table, /<Form\s+action=\{ORGANIZATION_DETAIL_PATH_PREFIX\}/);
  assert.match(table, /name="query"/);
  assert.match(table, /name="status"/);
  assert.doesNotMatch(table, /name="page"/);
  assert.match(table, /type="submit"/);
  assert.match(table, /<LifecycleStatusBadge status=\{row\.status\} \/>/);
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

test("the server page loads validated filters and preserves them in both pagination links", () => {
  const page = readSource("../page.tsx");
  const code = stripComments(page);

  assert.equal(/^\s*["']use client["']/.test(page), false);
  assert.match(code, /parseOrganizationDirectoryRequest\(await searchParams\)/);
  assert.match(code, /loadOrganizationDirectory\(request\)/);
  assert.match(code, /<OrganizationDirectory\s+load=\{load\}\s+filters=\{filters\}/);
  assert.match(code, /organizationDirectoryHref\(\{ \.\.\.filters, page: load\.page - 1 \}\)/);
  assert.match(code, /organizationDirectoryHref\(\{ \.\.\.filters, page: load\.page \+ 1 \}\)/);
  assert.match(
    code,
    /\{load\.hasMore &&\s*<Link\s+href=\{organizationDirectoryHref\(\{\s*\.\.\.filters,\s*page: load\.page \+ 1\s*\}\)\}\s+prefetch=\{false\}>Next page<\/Link>\}/,
    "the Next link must be gated by the API's hasMore flag",
  );
  // The empty-vs-unavailable decision cannot live here any more.
  assert.equal(/DIRECTORY_EMPTY_HEADING|No organizations yet/.test(code), false);
  assert.equal(/DIRECTORY_UNAVAILABLE_HEADING/.test(code), false);
});
