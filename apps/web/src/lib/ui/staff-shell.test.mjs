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

/**
 * Staff shell behaviour: what the dashboard shows a provisioning Owner, an active
 * Owner and a Manager, what the organization picker offers, and how the two
 * recovery screens differ from each other and from an outage.
 */

const site = (id, name) => ({ id, name, timezone: "Africa/Casablanca" });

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

test("provisioning workspaces await activation and expose no operational sites", () => {
  const sites = dashboardSitesView(organization({ status: "provisioning" }));
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /awaiting organization activation/i);
  assert.match(sites.explanation, /unavailable until the organization is activated/i);
  const workspace = view(organization({ status: "provisioning", sites: [site("s1", "Site")] })).workspace;
  assert.equal(workspace.mode, "awaiting-activation");
  assert.deepEqual(workspace.operationalSiteChoices, []);
  assert.equal(workspace.mayOfferSiteScopedWrites, false);
  assert.equal(workspace.mayOfferPlanWrites, false);
});

test("an Owner sees every operational site returned by context", () => {
  const sites = dashboardSitesView(
    organization({
      sites: [site("s1", "Casablanca Centre"), site("s2", "Rabat Agdal")],
    }),
  );
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites in this organization");
  assert.deepEqual(
    sites.sites.map((entry) => entry.name),
    ["Casablanca Centre", "Rabat Agdal"],
  );
  assert.equal(sites.siteCaption, "Organization site");
  assert.equal(sites.headline, "2 sites in this organization");
  assert.equal(sites.sites[0].timezone, "Africa/Casablanca");
});

test("a single operational site is described in the singular", () => {
  const sites = dashboardSitesView(organization({ sites: [site("s1", "Casablanca Centre")] }));
  assert.equal(sites.summary, "1 site in this organization");
});

test("a Manager sees the operational sites returned for their assignment", () => {
  const sites = dashboardSitesView(
    organization({
      role: "manager",
      sites: [site("s1", "Casablanca Centre"), site("s2", "Marrakech")],
    }),
  );
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites assigned to you");
  assert.equal(sites.siteCaption, "Assigned to you");
  assert.deepEqual(
    sites.sites.map((entry) => entry.name),
    ["Casablanca Centre", "Marrakech"],
  );
  assert.match(sites.explanation, /only within the assigned sites/i);
});

test("a zero-site Manager retains the workspace with a site-scope message", () => {
  const sites = dashboardSitesView(organization({ role: "manager", sites: [] }));
  assert.equal(sites.kind, "empty");
  assert.equal(sites.summary, "No sites are assigned to you yet.");
  assert.notEqual(sites.summary, NO_SITES_SUMMARY);
  assert.match(sites.explanation, /site-scoped changes require an actual assignment/i);
  assert.equal(view(organization({ role: "manager", sites: [] })).workspace.mode, "no-site-scope");
});

test("suspended Managers keep the workspace but site choices are unavailable", () => {
  const org = organization({ role: "manager", status: "suspended", sites: [] });
  const sites = dashboardSitesView(org);
  const workspace = view(org).workspace;
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /operational site choices are unavailable/i);
  assert.match(sites.explanation, /previous assignments or records are readable/i);
  assert.equal(workspace.mode, "read-only");
  assert.deepEqual(workspace.operationalSiteChoices, []);
  assert.equal(workspace.mayOfferSiteScopedWrites, false);
  assert.equal(workspace.mayOfferOrganizationPlanReads, true);
});

test("suspended Owners show returned sites as read context only", () => {
  const org = organization({ status: "suspended", sites: [site("s1", "Casablanca")] });
  const sites = dashboardSitesView(org);
  const workspace = view(org).workspace;
  assert.equal(sites.kind, "list");
  assert.equal(sites.siteCaption, "Read-only site context");
  assert.match(sites.explanation, /changes are unavailable/i);
  assert.deepEqual(workspace.operationalSiteChoices, []);
  assert.deepEqual(workspace.readContextSites, org.sites);
  assert.equal(workspace.mayOfferPlanWrites, false);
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
      sites: [site("s1", "Tangier"), site("s2", "Old")],
    }),
  ]);
  assert.deepEqual(
    options.map((option) => option.href),
    ["/dashboard?organization=org-1", "/dashboard?organization=org-2"],
  );
  assert.equal(options[0].lifecycle.label, "Provisioning");
  assert.equal(options[0].siteSummary, "Awaiting activation");
  assert.equal(options[1].role.label, "Manager");
  assert.equal(options[1].siteSummary, "2 assigned sites");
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
  const noSites = noSitesState();
  const sites = noSites.state;

  assert.notEqual(access.status, sites.status);
  assert.notEqual(access.title, sites.title);
  assert.match(noSites.lead, /this organization has no active site assigned/i);
  assert.doesNotMatch(noSites.lead, /none of your organizations/i);
  assert.match(sites.description, /assign you to an active site in this organization/i);
  assert.doesNotMatch(sites.description, /activate a site/i);
  assert.match(sites.title, /not assigned to an active site/i);
  assert.match(sites.description, /organization membership remains active/i);
  assert.equal(sites.actions[0].href, "/select-organization");
  assert.equal(sites.logout, "secondary");
});

test("both recovery screens state a next step rather than a dead end", () => {
  for (const state of [noAccessState().state, noSitesState().state]) {
    assert.ok(state.steps.length >= 2, state.status);
    assert.ok(state.actions.length >= 2, state.status);
    // Every action is a real destination of this application.
    for (const action of state.actions) {
      assert.match(action.href, /^\/(invite|login|signup|start|dashboard|select-organization)?$/);
    }
  }
});
