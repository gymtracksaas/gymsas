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
  assert.doesNotMatch(`${sites.summary} ${sites.explanation}`, /pas accès|inactive|site actif/i);
});

test("provisioning Owner and Manager have awaiting-activation state", () => {
  for (const role of ["owner", "manager"]) {
    const sites = dashboardSitesView(organization({ role, status: "provisioning", sites: [] }));
    assert.equal(sites.kind, "empty");
    assert.match(sites.summary, /en attente de l’activation/i);
    assert.doesNotMatch(sites.explanation, /retiré|pas accès/i);
  }
});

test("active Owner sees every returned site with its original timezone", () => {
  const sites = dashboardSitesView(organization({
    sites: [site("s1", "Casablanca Centre"), site("s2", "Rabat Agdal", "UTC")],
  }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "2 sites dans cette salle");
  assert.equal(sites.siteCaption, "Site de la salle");
  assert.deepEqual(sites.sites, [site("s1", "Casablanca Centre"), site("s2", "Rabat Agdal", "UTC")]);
  assert.doesNotMatch(sites.headline, /site actif|site inactif/i);
});

test("active Manager sees only API-returned assignments", () => {
  const sites = dashboardSitesView(organization({ role: "manager", sites: [site("s1", "Tangier")] }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.summary, "1 site attribué");
  assert.equal(sites.siteCaption, "Site attribué");
  assert.deepEqual(sites.sites, [site("s1", "Tangier")]);
});

test("active zero-site Manager gets site-scope copy, not account denial", () => {
  const sites = dashboardSitesView(organization({ role: "manager" }));
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /aucun site.*attribué/i);
  assert.match(sites.explanation, /espace de la salle/i);
});

test("suspended Manager has no operational choices but records are unknown", () => {
  const sites = dashboardSitesView(organization({ role: "manager", status: "suspended", sites: [] }));
  assert.equal(sites.kind, "empty");
  assert.match(sites.summary, /suspendue/i);
  assert.match(sites.explanation, /anciennes fiches peuvent rester visibles/i);
  assert.doesNotMatch(`${sites.summary} ${sites.explanation}`, /aucun site.*attribué|aucune fiche/i);
});

test("suspended Owner retains returned read-only site context", () => {
  const sites = dashboardSitesView(organization({ status: "suspended", sites: [site("s1", "Rabat")] }));
  assert.equal(sites.kind, "list");
  assert.equal(sites.siteCaption, "Site en lecture seule");
  assert.deepEqual(sites.sites, [site("s1", "Rabat")]);
  assert.match(sites.explanation, /modifications sont indisponibles/i);
});

test("dashboard view preserves role, lifecycle, count and platform Admin flag", () => {
  const rendered = view(organization({ status: "provisioning", role: "manager" }),
    { organizationCount: 3, platformAdmin: true });
  assert.equal(rendered.organizationName, "Atlas Gym");
  assert.equal(rendered.role.label, "Manager");
  assert.equal(rendered.lifecycle.label, "En préparation");
  assert.equal(rendered.workspace.mode, "awaiting-activation");
  assert.equal(rendered.workspace.mayOfferPlanWrites, false);
  assert.equal(rendered.signedInEmail, "owner@example.com");
  assert.equal(rendered.organizationCount, 3);
  assert.equal(rendered.platformAdmin, true);
  assert.equal(DASHBOARD_EYEBROW, "Gymtrack · Espace de travail");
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
  assert.equal(options[0].siteSummary, "En attente d’activation");
  assert.match(options[1].siteSummary, /lecture seule/i);
  assert.match(options[2].siteSummary, /^1 site en lecture seule$/);
  assert.equal(options[3].siteSummary, "1 site attribué");
  assert.doesNotMatch(options.map((x) => x.siteSummary).join(" "), /site actif|site inactif/i);
});

test("picker text includes organization count and switch guidance", () => {
  assert.match(organizationPickerCopy(1).lead, /1 organisation\./);
  assert.match(organizationPickerCopy(4).lead, /4 organisations\./);
  assert.match(organizationPickerCopy(4).lead, /changer plus tard/i);
});

test("no access is a neutral access fact, never an outage", () => {
  const screen = noAccessState();
  assert.equal(screen.state.tone, "neutral");
  assert.equal(screen.state.status, "Aucun espace");
  assert.match(screen.lead, /ne fait encore partie d’aucune équipe/i);
  assert.match(screen.state.description, /ne fait partie de l’équipe d’aucune salle/i);
  assert.equal(screen.state.steps.length, 3);

  const copy = `${screen.state.title} ${screen.state.description}`.toLowerCase();
  for (const forbidden of [
    "temporairement",
    "ne répond pas",
    "réessay",
    "indisponible",
  ]) {
    assert.equal(copy.includes(forbidden), false, `no access must not say "${forbidden}"`);
  }
  // It disclaims being a service problem outright, so the two states can never be
  // read as the same thing.
  assert.match(screen.state.description, /pas un problème de service/i);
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
  assert.match(sites.title, /aucun site ne vous est encore attribué/i);
  assert.match(sites.description, /vos sites, pas votre compte/i);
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