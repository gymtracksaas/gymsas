import test from "node:test";
import assert from "node:assert/strict";

import {
  DASHBOARD_EYEBROW,
  dashboardViewFor,
  dashboardSitesView,
  noAccessState,
  noSitesState,
  organizationHref,
  organizationOptions,
  organizationPickerCopy,
  shouldShowNoSitesRecovery,
} from "./staff-shell.ts";

/**
 * Staff shell behaviour: what the dashboard shows a provisioning Owner, an active
 * Owner and a Manager, what the organization picker offers, and how the two
 * recovery screens differ from each other and from an outage.
 */

const site = (id, name, timezone = "Africa/Casablanca") => ({ id, name, timezone });

const organization = (overrides = {}) => ({
  id: "org-1",
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [],
  ...overrides,
});

const view = (org, extra = {}) =>
  dashboardViewFor({
    organization: org,
    signedInEmail: "owner@example.com",
    organizationCount: 1,
    platformAdmin: false,
    ...extra,
  });

test("an Owner with no sites in context gets neutral availability wording", () => {
  const sites = dashboardSitesView(organization({ status: "provisioning" }));
  assert.equal(sites.kind, "empty");
  assert.equal(sites.summary, "No sites are currently available in this workspace.");
  assert.match(sites.explanation, /site details appear here/i);
});

test("an Owner sees the sites returned by context without claiming activation state", () => {
  const sites = dashboardSitesView(
    organization({
      sites: [site("s1", "Casablanca Centre"), { ...site("s2", "Rabat Agdal"), isActive: false }],
    }),
  );
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites");
  assert.deepEqual(
    sites.sites.map((entry) => entry.name),
    ["Casablanca Centre", "Rabat Agdal"],
  );
  assert.equal(sites.siteCaption, "Site");
  assert.equal(sites.headline, "2 sites");
});

test("a single site is described in the singular", () => {
  const sites = dashboardSitesView(organization({ sites: [site("s1", "Casablanca Centre")] }));
  assert.equal(sites.summary, "1 site");
});

test("a Manager sees only the sites assigned to them, ignoring unsupported activation fields", () => {
  const sites = dashboardSitesView(
    organization({
      role: "manager",
      sites: [site("s1", "Casablanca Centre"), { ...site("s2", "Marrakech"), isActive: false }],
    }),
  );
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites assigned to you");
  assert.equal(sites.siteCaption, "Assigned to you");
  assert.deepEqual(
    sites.sites.map((entry) => entry.name),
    ["Casablanca Centre", "Marrakech"],
  );
  assert.match(sites.explanation, /only in the sites listed here/i);
});

test("a Manager with no assignment gets a site-scope message, not an access one", () => {
  const sites = dashboardSitesView(organization({ role: "manager", sites: [] }));
  assert.equal(sites.kind, "empty");
  assert.equal(sites.summary, "No sites are assigned to you yet.");
  assert.match(sites.explanation, /assigns sites to you/i);
});

test("a suspended Manager with an empty context is not told they have no assignments", () => {
  const sites = dashboardSitesView(organization({ role: "manager", status: "suspended", sites: [] }));
  assert.equal(sites.kind, "empty");
  assert.equal(sites.summary, "Site details are not available for this organization right now.");
  assert.match(sites.explanation, /Membership plans remain available/);
});

test("no-site recovery is limited to active Managers with an empty site context", () => {
  assert.equal(shouldShowNoSitesRecovery(organization({ role: "manager", status: "active", sites: [] })), true);
  for (const org of [
    organization({ role: "owner", status: "active", sites: [] }),
    organization({ role: "manager", status: "suspended", sites: [] }),
    organization({ role: "manager", status: "provisioning", sites: [] }),
    organization({ role: "manager", status: "active", sites: [site("s1", "Tangier")] }),
  ]) assert.equal(shouldShowNoSitesRecovery(org), false);
});

test("the dashboard header carries organization, role and lifecycle", () => {
  const rendered = view(
    organization({ status: "provisioning", role: "manager" }),
    { organizationCount: 3, platformAdmin: true },
  );
  assert.equal(rendered.organizationName, "Atlas Gym");
  assert.equal(rendered.role.label, "Manager");
  assert.equal(rendered.lifecycle.label, "Provisioning");
  assert.equal(rendered.signedInEmail, "owner@example.com");
  assert.equal(rendered.organizationCount, 3);
  assert.equal(rendered.platformAdmin, true);
  assert.equal(DASHBOARD_EYEBROW, "Gymtrack · Staff workspace");
});

test("the organization picker links to the validated dashboard route", () => {
  assert.equal(organizationHref("org-1"), "/dashboard?organization=org-1");
  assert.equal(
    organizationHref("org with space/slash"),
    "/dashboard?organization=org%20with%20space%2Fslash",
  );

  const options = organizationOptions([
    organization({ id: "org-1", name: "Atlas Gym", status: "provisioning", sites: [] }),
    organization({
      id: "org-2",
      name: "Rif Gym",
      role: "manager",
      status: "active",
      sites: [site("s1", "Tangier"), { ...site("s2", "Old"), isActive: false }],
    }),
  ]);
  assert.deepEqual(
    options.map((option) => option.href),
    ["/dashboard?organization=org-1", "/dashboard?organization=org-2"],
  );
  assert.equal(options[0].lifecycle.label, "Provisioning");
  assert.equal(options[0].siteSummary, "No sites available");
  assert.equal(options[1].role.label, "Manager");
  assert.equal(options[1].siteSummary, "2 sites");
});

test("the picker says how many organizations there are to choose from", () => {
  assert.match(organizationPickerCopy(1).lead, /1 organization\./);
  assert.match(organizationPickerCopy(4).lead, /4 organizations\./);
  assert.match(organizationPickerCopy(4).lead, /switch later/i);
});

test("no access is a neutral access fact, never an outage", () => {
  const screen = noAccessState();
  assert.equal(screen.state.tone, "neutral");
  assert.equal(screen.state.status, "No workspace");
  assert.match(screen.lead, /not staff in any organization/i);
  assert.match(screen.state.description, /access fact, not a service problem/i);
  assert.equal(screen.state.steps.length, 3);

  const copy = `${screen.state.title} ${screen.state.description}`.toLowerCase();
  for (const forbidden of [
    "temporarily unavailable",
    "could not reach",
    "try again",
    "unavailable",
  ]) {
    assert.equal(copy.includes(forbidden), false, `no access must not say "${forbidden}"`);
  }
  // It disclaims being a service problem outright, so the two states can never be
  // read as the same thing.
  assert.match(screen.state.description, /not a service problem/i);
});

test("no access offers the two real recovery paths, including sign-out", () => {
  const { state } = noAccessState();
  const hrefs = state.actions.map((action) => action.href);
  assert.ok(hrefs.includes("/invite"), "an invited account needs a way to open its link");
  assert.ok(hrefs.includes("/"));
  assert.equal(state.logout, "secondary");
  // Sign-out is offered as a control, not as a link.
  assert.equal(hrefs.includes("/logout"), false);
});

test("no sites is a different state from no access, and says so", () => {
  const access = noAccessState().state;
  const sites = noSitesState().state;

  assert.notEqual(access.status, sites.status);
  assert.notEqual(access.title, sites.title);
  assert.match(sites.title, /not assigned to a site/i);
  assert.match(sites.description, /site scope, not about your account/i);
  assert.equal(sites.actions[0].href, "/select-organization");
  assert.equal(sites.logout, "secondary");
});

test("a zero-site Manager can discover organization-scoped read-only plans", () => {
  const state = noSitesState("/dashboard/plans?organization=org-1").state;
  assert.ok(state.actions.some((action) =>
    action.href === "/dashboard/plans?organization=org-1" && action.label === "View membership plans",
  ));
});

test("both recovery screens state a next step rather than a dead end", () => {
  for (const state of [noAccessState().state, noSitesState().state]) {
    assert.ok(state.steps.length >= 3, state.status);
    assert.ok(state.actions.length >= 2, state.status);
    // Every action is a real destination of this application.
    for (const action of state.actions) {
      assert.match(action.href, /^\/(invite|login|signup|start|dashboard|select-organization)?$/);
    }
  }
});
