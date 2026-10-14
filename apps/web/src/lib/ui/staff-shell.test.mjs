import test from "node:test";
import assert from "node:assert/strict";

import {
  DASHBOARD_EYEBROW,
  NO_SITES_SUMMARY,
  dashboardViewFor,
  dashboardSitesView,
  noAccessState,
  noSitesState,
  organizationHref,
  organizationOptions,
  organizationPickerCopy,
} from "./staff-shell.ts";

const site = (id, name, timezone = "Africa/Casablanca") => ({ id, name, timezone });
const organization = (overrides = {}) => ({
  id: "org-1", name: "Atlas Gym", role: "owner", status: "active", sites: [], ...overrides,
});
const view = (org, extra = {}) => dashboardViewFor({
  organization: org,
  signedInEmail: "owner@example.com",
  organizationCount: 1,
  platformAdmin: false,
  ...extra,
});

test("active Owner without sites keeps the workspace in a setup state", () => {
  const sites = dashboardSitesView(organization());
  assert.equal(sites.kind, "empty");
  assert.equal(sites.summary, NO_SITES_SUMMARY);
  assert.doesNotMatch(`${sites.summary} ${sites.explanation}`, /no access|inactive|active site/i);
});

test("provisioning Owner and Manager have awaiting-activation state", () => {
  for (const role of ["owner", "manager"]) {
    const sites = dashboardSitesView(organization({ role, status: "provisioning", sites: [] }));
    assert.equal(sites.kind, "empty");
    assert.match(sites.summary, /awaiting.*activation/i);
    assert.doesNotMatch(sites.explanation, /assignments removed|no staff access/i);
  }
});

test("active Owner sees every returned site with its original timezone", () => {
  const sites = dashboardSitesView(organization({
    sites: [site("s1", "Casablanca Centre"), site("s2", "Rabat Agdal", "UTC")],
  }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites in this organization");
  assert.equal(sites.siteCaption, "Organization site");
  assert.deepEqual(sites.sites, [site("s1", "Casablanca Centre"), site("s2", "Rabat Agdal", "UTC")]);
  assert.doesNotMatch(sites.headline, /active site|inactive site/i);
});

test("active Manager sees only API-returned assignments", () => {
  const sites = dashboardSitesView(organization({ role: "manager", sites: [site("s1", "Tangier")] }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "1 site assigned to you");
  assert.equal(sites.siteCaption, "Assigned to you");
  assert.deepEqual(sites.sites, [site("s1", "Tangier")]);
});

test("active zero-site Manager gets site-scope copy, not account denial", () => {
  const sites = dashboardSitesView(organization({ role: "manager" }));
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /no site.*assigned/i);
  assert.match(sites.explanation, /organization workspace/i);
});

test("suspended Manager has no operational choices but records are unknown", () => {
  const sites = dashboardSitesView(organization({ role: "manager", status: "suspended", sites: [] }));
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /suspended/i);
  assert.match(sites.explanation, /does not determine/i);
  assert.doesNotMatch(`${sites.summary} ${sites.explanation}`, /no sites are assigned|no historical records/i);
});

test("suspended Owner retains returned read-only site context", () => {
  const sites = dashboardSitesView(organization({ status: "suspended", sites: [site("s1", "Rabat")] }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.siteCaption, "Read-only site context");
  assert.deepEqual(sites.sites, [site("s1", "Rabat")]);
  assert.match(sites.explanation, /changes are unavailable/i);
});

test("dashboard view preserves role, lifecycle, count and platform Admin flag", () => {
  const rendered = view(organization({ status: "provisioning", role: "manager" }),
    { organizationCount: 3, platformAdmin: true });
  assert.equal(rendered.organizationName, "Atlas Gym");
  assert.equal(rendered.role.label, "Manager");
  assert.equal(rendered.lifecycle.label, "Provisioning");
  assert.equal(rendered.workspace.mode, "awaiting-activation");
  assert.equal(rendered.workspace.mayOfferPlanWrites, false);
  assert.equal(rendered.signedInEmail, "owner@example.com");
  assert.equal(rendered.organizationCount, 3);
  assert.equal(rendered.platformAdmin, true);
  assert.equal(DASHBOARD_EYEBROW, "Gymtrack · Staff workspace");
});

test("picker uses validated dashboard links and lifecycle-aware summaries", () => {
  assert.equal(organizationHref("org-1"), "/dashboard?organization=org-1");
  assert.equal(organizationHref("org with space/slash"), "/dashboard?organization=org%20with%20space%2Fslash");
  const options = organizationOptions([
    organization({ id: "o1", status: "provisioning" }),
    organization({ id: "o2", role: "manager", status: "suspended" }),
    organization({ id: "o3", role: "owner", status: "suspended", sites: [site("s1", "Agdal")] }),
    organization({ id: "o4", role: "manager", sites: [site("s2", "Hay Riad")] }),
  ]);
  assert.deepEqual(options.map((item) => item.href), [
    "/dashboard?organization=o1", "/dashboard?organization=o2",
    "/dashboard?organization=o3", "/dashboard?organization=o4",
  ]);
  assert.equal(options[0].siteSummary, "Awaiting activation");
  assert.match(options[1].siteSummary, /read-only/i);
  assert.match(options[2].siteSummary, /read context/i);
  assert.equal(options[3].siteSummary, "1 assigned site");
  assert.doesNotMatch(options.map((x) => x.siteSummary).join(" "), /active site|inactive site/i);
});

test("picker text includes organization count and switch guidance", () => {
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