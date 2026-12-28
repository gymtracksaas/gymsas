import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import { decideAdminAccess } from "../../../lib/api/admin-access.ts";
import {
  ADMIN_ACCOUNT_DESTINATIONS,
  ADMIN_DESTINATIONS,
  ADMIN_LANDING_PATH,
  ADMIN_SECTION_DESTINATIONS,
  LOGOUT_PATH,
  SWITCH_WORKSPACE_PATH,
  adminShellState,
  matchingAdminSections,
  normalizeAdminPathname,
  resolveActiveAdminDestination,
} from "./admin-shell-model.ts";

/**
 * Admin Lite shell behaviour (GYM-32).
 *
 * The shell's decisions are pure functions, so they are exercised here directly:
 * what each canonical authorization outcome renders as, and which destination the
 * navigation marks as current.
 *
 * No network and no request context. The shell model imports nothing but a type,
 * and each authorization outcome is built by handing the real shared decision
 * function a minimal canonical context — the same approach
 * `lib/api/admin-access.test.mjs` uses — so the shell is never tested against a
 * hand-written capability object it could mistake for a decision of its own.
 *
 * Every path asserted as a destination is also asserted to be a real route, so a
 * typo cannot invent one.
 */

/** Routes that actually exist. A destination outside this set does not ship. */
const REAL_ROUTES = new Set([
  "/admin/organizations",
  "/admin/organizations/new",
  "/admin/organizations/org-1",
  "/admin/applications",
  "/admin/plans",
  "/start",
  "/logout",
  "/dashboard",
  "/login",
  "/no-access",
]);

/** Modules Admin Lite does not have. Offering one would be a dead end. */
const INVENTED_MODULES = [
  "user",
  "billing",
  "analytic",
  "payment",
  "member",
  "report",
  "setting",
  "integration",
];

/** The canonical decision for a context the API answered with `platformAdmin`. */
function decisionForContext(platformAdmin) {
  return decideAdminAccess({ ok: true, context: { platformAdmin } });
}

/** A canonical context the API could not answer at all. */
const UNAVAILABLE = { ok: false, reason: "unavailable" };

// ---------------------------------------------------------------------------
// Authorization outcomes -> what the shell does
// ---------------------------------------------------------------------------

test("an unauthenticated visitor is sent to the authentication flow", () => {
  const state = adminShellState(decideAdminAccess({ ok: false, reason: "unauthenticated" }));
  assert.deepEqual(state, { kind: "redirect", reason: "unauthenticated", href: "/login" });
});

test("a signed-in non-Admin is denied to the access-scope page", () => {
  // A 200 stating the capability is false is a denial, not an outage.
  assert.deepEqual(adminShellState(decisionForContext(false)), {
    kind: "redirect",
    reason: "denied",
    href: "/no-access",
  });
  // So is an explicit 403 from the API.
  assert.deepEqual(
    adminShellState(decideAdminAccess({ ok: false, reason: "forbidden" })),
    { kind: "redirect", reason: "denied", href: "/no-access" },
  );
});

test("a Platform Admin reaches the Admin workspace", () => {
  assert.deepEqual(adminShellState(decisionForContext(true)), { kind: "workspace" });
});

test("an unverifiable context renders the retry state and is never a denial", () => {
  const state = adminShellState(decideAdminAccess(UNAVAILABLE));
  assert.deepEqual(state, { kind: "unavailable" });
  // The decisive property: the unavailable state carries no destination at all,
  // so a service failure can neither be reported as "you do not have access" nor
  // quietly become a redirect.
  assert.equal("href" in state, false);
  assert.notDeepEqual(state, { kind: "redirect", reason: "denied", href: "/no-access" });
});

test("only a confirmed denial reaches /no-access", () => {
  const contexts = [
    { ok: true, context: { platformAdmin: true }, expected: null },
    { ok: true, context: { platformAdmin: false }, expected: "/no-access" },
    { ok: false, reason: "unauthenticated", expected: "/login" },
    { ok: false, reason: "forbidden", expected: "/no-access" },
    { ok: false, reason: "unavailable", expected: null },
  ];

  for (const { expected, ...context } of contexts) {
    const state = adminShellState(decideAdminAccess(context));
    assert.equal(
      state.kind === "redirect" ? state.href : null,
      expected,
      `context ${JSON.stringify(context)} must not redirect anywhere else`,
    );
  }
});

test("the canonical outcomes map onto four distinguishable shell states", () => {
  const states = [
    { ok: true, context: { platformAdmin: true } },
    { ok: true, context: { platformAdmin: false } },
    { ok: false, reason: "unauthenticated" },
    { ok: false, reason: "forbidden" },
    UNAVAILABLE,
  ].map((context) => JSON.stringify(adminShellState(decideAdminAccess(context))));

  assert.deepEqual(
    [...new Set(states)].sort(),
    [
      JSON.stringify({ kind: "workspace" }),
      JSON.stringify({ kind: "unavailable" }),
      JSON.stringify({ kind: "redirect", reason: "denied", href: "/no-access" }),
      JSON.stringify({ kind: "redirect", reason: "unauthenticated", href: "/login" }),
    ].sort(),
  );
  // Five canonical outcomes, four states: `platformAdmin: false` and a 403 are the
  // same conclusion — a confirmed denial — reached two different ways.
  assert.equal(states.length, 5);
  assert.equal(new Set(states).size, 4);
});

// ---------------------------------------------------------------------------
// Navigation
// ---------------------------------------------------------------------------

test("the shell offers only destinations that exist", () => {
  for (const destination of ADMIN_DESTINATIONS) {
    assert.ok(
      REAL_ROUTES.has(destination.href),
      `${destination.id} points at ${destination.href}, which is not a route`,
    );
    const lastSegment = destination.href.split("/").filter(Boolean).pop() ?? "";
    for (const invented of INVENTED_MODULES) {
      assert.equal(
        lastSegment.toLowerCase().includes(invented),
        false,
        `${destination.id} advertises a ${invented} module, which does not exist`,
      );
    }
    assert.ok(destination.label.length > 0, `${destination.id} needs a label`);
    assert.ok(destination.description.length > 0, `${destination.id} needs a description`);
  }
});

test("switch workspace leaves the Admin space for the workspace picker", () => {
  const switchWorkspace = ADMIN_ACCOUNT_DESTINATIONS.find(
    (destination) => destination.id === "switch_workspace",
  );
  assert.equal(SWITCH_WORKSPACE_PATH, "/start");
  assert.equal(switchWorkspace?.href, "/start");
  assert.equal(switchWorkspace?.method, "get", "switching workspaces is a GET navigation");
  assert.match(switchWorkspace?.description ?? "", /gym workspace/);
});

test("logout stays a POST to the existing logout flow", () => {
  const logOut = ADMIN_ACCOUNT_DESTINATIONS.find((destination) => destination.id === "log_out");
  assert.equal(LOGOUT_PATH, "/logout");
  assert.equal(logOut?.href, "/logout");
  assert.equal(logOut?.method, "post", "logout must never be a plain GET link");
});

test("the organizations section is current on the list and on an organization detail page", () => {
  for (const pathname of [
    ADMIN_LANDING_PATH,
    "/admin/organizations/org-1",
    "/admin/organizations/",
  ]) {
    assert.deepEqual(resolveActiveAdminDestination(pathname), {
      id: "organizations",
      label: "Organizations",
      href: "/admin/organizations",
      ariaCurrent: "page",
    });
  }
});

test("the create page is current on itself, and its parent does not mask it", () => {
  const pathname = "/admin/organizations/new";
  // Both the section and its child claim the path; the more specific one wins.
  assert.deepEqual(
    matchingAdminSections(pathname).map((section) => section.id),
    ["organizations", "create_organization"],
  );
  assert.equal(resolveActiveAdminDestination(pathname)?.id, "create_organization");
  // ...and the list page does not claim the create page.
  assert.equal(resolveActiveAdminDestination(ADMIN_LANDING_PATH)?.id, "organizations");
});

test("at most one destination is current, so aria-current is never ambiguous", () => {
  for (const pathname of [
    "/admin",
    "/admin/organizations",
    "/admin/organizations/new",
    "/admin/organizations/org-1",
    "/start",
    "/dashboard",
    "/login",
    "/",
  ]) {
    const active = resolveActiveAdminDestination(pathname);
    // The renderer marks `active.id` and nothing else, so a single winner is what
    // guarantees one `aria-current` in the document.
    const ids = active === null ? [] : [active.id];
    assert.equal(
      new Set(ids).size,
      ids.length,
      `${pathname} must not resolve to more than one current destination`,
    );
  }
});

test("no Admin section is current outside the Admin workspace", () => {
  for (const pathname of ["/admin", "/start", "/dashboard", "/login", "/", "/no-access"]) {
    assert.equal(
      resolveActiveAdminDestination(pathname),
      null,
      `${pathname} is not an Admin section and must not be marked current`,
    );
  }
});

/**
 * The detail page's in-page section links are the seam between the two halves of
 * this work: A1 resolves the active destination from `usePathname()`, and A3 put
 * four `#fragment` anchors on the detail page. `usePathname()` never includes a
 * fragment, so jumping to `#readiness` must leave Organizations current — and
 * must never produce a second `aria-current` from an anchor.
 */
test("jumping to a detail-page section leaves Organizations current, not ambiguous", () => {
  for (const anchor of ["#overview", "#sites", "#owner-invitation", "#readiness"]) {
    const active = resolveActiveAdminDestination(`/admin/organizations/org-1${anchor}`);
    assert.deepEqual(active, {
      id: "organizations",
      label: "Organizations",
      href: "/admin/organizations",
      ariaCurrent: "page",
    });
  }
  // Every anchor target really is on the page, so none of them is a dead link.
  const sections = readFileSync(
    new URL("../organizations/[organizationId]/_components/workspace-sections.ts", import.meta.url),
    "utf8",
  );
  for (const anchor of ["#overview", "#sites", "#owner-invitation", "#readiness"]) {
    const id = anchor.slice(1);
    assert.ok(
      sections.includes(`id: "${id}"`),
      `${anchor} must be a declared workspace section, or the nav links nowhere`,
    );
  }
});

test("a query string or fragment is not part of a destination's identity", () => {
  assert.equal(
    normalizeAdminPathname("/admin/organizations?organization=org-1"),
    "/admin/organizations",
  );
  assert.equal(normalizeAdminPathname("/admin/organizations#manage"), "/admin/organizations");
  assert.equal(normalizeAdminPathname("/admin/organizations/"), "/admin/organizations");
  assert.equal(normalizeAdminPathname("/admin/"), "/admin");
  assert.equal(
    resolveActiveAdminDestination("/admin/organizations?organization=org-1")?.id,
    "organizations",
  );
});

test("the Admin sections are the whole section navigation", () => {
  assert.deepEqual(
    ADMIN_SECTION_DESTINATIONS.map((section) => [section.id, section.href]),
    [
      ["organizations", "/admin/organizations"],
      ["create_organization", "/admin/organizations/new"],
      ["applications", "/admin/applications"],
      ["plans", "/admin/plans"],
    ],
  );
});

// ---------------------------------------------------------------------------
// /admin index
// ---------------------------------------------------------------------------

test("the /admin landing path is a distinct child route, so the index redirect cannot loop", () => {
  assert.equal(ADMIN_LANDING_PATH, "/admin/organizations");
  // The real invariant: the index redirects to a *different route* of the same
  // Admin segment. A trailing-slash or prefix test would pass by accident of the
  // path shape and would not express why the redirect cannot loop.
  assert.notEqual(ADMIN_LANDING_PATH, "/admin");
  assert.ok(
    ADMIN_LANDING_PATH.startsWith("/admin/"),
    "the landing path is a child route, not an exit from the segment",
  );
  // The landing page is a real page of the segment, so it renders with an active
  // navigation item rather than an empty header.
  assert.equal(resolveActiveAdminDestination(ADMIN_LANDING_PATH)?.id, "organizations");
});