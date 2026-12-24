import test from "node:test";
import assert from "node:assert/strict";
import { staffWorkspaceStateFor } from "./staff-workspace-state.ts";

const site = (id) => ({ id, name: `Site ${id}`, timezone: "Africa/Casablanca" });
const organization = (role, status, sites = []) => ({
  id: "org-1", name: "Atlas Gym", role, status, sites,
});

test("active Owners with sites get scoped writes and Plan management", () => {
  const result = staffWorkspaceStateFor(organization("owner", "active", [site("s1"), site("s2")]));
  assert.equal(result.mode, "operational");
  assert.equal(result.mayOfferSiteScopedWrites, true);
  assert.equal(result.mayOfferPlanWrites, true);
  assert.equal(result.mayOfferOrganizationPlanReads, true);
  assert.deepEqual(result.operationalSiteChoices, [site("s1"), site("s2")]);
  assert.deepEqual(result.readContextSites, []);
});

test("a custom role receives no site-scoped or Plan write affordances", () => {
  // The API denies Member/Membership writes for a custom role (its routes declare
  // no action permission yet), and plan writes stay Owner-only. Legacy staff are
  // unchanged.
  const custom = staffWorkspaceStateFor(organization("custom", "active", [site("s1")]));
  assert.equal(custom.mayOfferSiteScopedWrites, false);
  assert.equal(custom.mayOfferPlanWrites, false);
  assert.equal(custom.operationalSiteChoices.length, 1);
  assert.equal(staffWorkspaceStateFor(organization("manager", "active", [site("s1")])).mayOfferSiteScopedWrites, true);
  assert.equal(staffWorkspaceStateFor(organization("owner", "active", [site("s1")])).mayOfferSiteScopedWrites, true);
});

test("active Owners without sites need setup, not a blocked workspace", () => {
  const result = staffWorkspaceStateFor(organization("owner", "active"));
  assert.equal(result.mode, "site-setup");
  assert.equal(result.mayOfferSiteScopedWrites, false);
  assert.equal(result.mayOfferPlanWrites, true);
  assert.equal(result.mayOfferOrganizationPlanReads, true);
});

test("active assigned Managers can offer site-scoped writes, never Plan writes", () => {
  const result = staffWorkspaceStateFor(organization("manager", "active", [site("assigned")]));
  assert.equal(result.mode, "operational");
  assert.deepEqual(result.operationalSiteChoices, [site("assigned")]);
  assert.equal(result.mayOfferSiteScopedWrites, true);
  assert.equal(result.mayOfferPlanWrites, false);
  assert.equal(result.mayOfferOrganizationPlanReads, true);
});

test("active unassigned Managers keep organization Plan-read entry", () => {
  const result = staffWorkspaceStateFor(organization("manager", "active"));
  assert.equal(result.mode, "no-site-scope");
  assert.deepEqual(result.operationalSiteChoices, []);
  assert.equal(result.mayOfferSiteScopedWrites, false);
  assert.equal(result.mayOfferPlanWrites, false);
  assert.equal(result.mayOfferOrganizationPlanReads, true);
});

test("suspended Owners retain read context but no mutable site choices", () => {
  const result = staffWorkspaceStateFor(organization("owner", "suspended", [site("s1")]));
  assert.equal(result.mode, "read-only");
  assert.deepEqual(result.readContextSites, [site("s1")]);
  assert.deepEqual(result.operationalSiteChoices, []);
  assert.equal(result.mayOfferSiteScopedWrites, false);
  assert.equal(result.mayOfferPlanWrites, false);
});

test("suspended Managers expose no operational sites and make no historical read claim", () => {
  const result = staffWorkspaceStateFor(organization("manager", "suspended"));
  assert.equal(result.mode, "read-only");
  assert.deepEqual(result.operationalSiteChoices, []);
  assert.deepEqual(result.readContextSites, []);
  assert.equal(result.mayOfferSiteScopedWrites, false);
  assert.equal(result.mayOfferPlanWrites, false);
  assert.match(result.description, /Aucun site n’est affiché/i);
  assert.match(result.description, /peuvent rester visibles selon votre accès/i);
});

test("provisioning Owners and Managers await activation without writes", () => {
  for (const role of ["owner", "manager"]) {
    const result = staffWorkspaceStateFor(organization(role, "provisioning"));
    assert.equal(result.mode, "awaiting-activation");
    assert.deepEqual(result.operationalSiteChoices, []);
    assert.equal(result.mayOfferSiteScopedWrites, false);
    assert.equal(result.mayOfferPlanWrites, false);
    assert.equal(result.mayOfferOrganizationPlanReads, false);
  }
});

test("fresh status and assignment changes recalculate capabilities without caching", () => {
  const org = organization("manager", "active", [site("s1")]);
  assert.equal(staffWorkspaceStateFor(org).mayOfferSiteScopedWrites, true);
  const suspended = { ...org, status: "suspended", sites: [] };
  assert.equal(staffWorkspaceStateFor(suspended).mayOfferSiteScopedWrites, false);
  const restoredWithoutSite = { ...org, sites: [] };
  assert.equal(staffWorkspaceStateFor(restoredWithoutSite).mode, "no-site-scope");
  assert.equal(staffWorkspaceStateFor(restoredWithoutSite).mayOfferSiteScopedWrites, false);
  assert.equal(staffWorkspaceStateFor(org).mayOfferSiteScopedWrites, true);
});

// GYM-59 Fix 04: states are derived per newly validated organization.
test("GYM-59 Fix 04: organization switching never inherits another organization’s write presentation", () => {
  const owner = organization("owner", "active", [site("owner-site")]);
  const suspendedManager = organization("manager", "suspended");
  const ownerState = staffWorkspaceStateFor(owner);
  assert.equal(ownerState.mayOfferPlanWrites, true);
  assert.equal(ownerState.mayOfferSiteScopedWrites, true);
  const managerState = staffWorkspaceStateFor(suspendedManager);
  assert.equal(managerState.mode, "read-only");
  assert.equal(managerState.mayOfferPlanWrites, false);
  assert.equal(managerState.mayOfferSiteScopedWrites, false);
  assert.deepEqual(managerState.operationalSiteChoices, []);
  assert.equal(staffWorkspaceStateFor(owner).mayOfferPlanWrites, true);
});

test("GYM-59 Fix 04: lifecycle transitions disable and restore scoped presentation", () => {
  const assigned = organization("manager", "active", [site("assigned")]);
  const suspended = organization("manager", "suspended", []);
  const provisioning = organization("manager", "provisioning", []);
  assert.equal(staffWorkspaceStateFor(assigned).mayOfferSiteScopedWrites, true);
  assert.equal(staffWorkspaceStateFor(suspended).mayOfferSiteScopedWrites, false);
  assert.equal(staffWorkspaceStateFor(suspended).mode, "read-only");
  assert.equal(staffWorkspaceStateFor(provisioning).mode, "awaiting-activation");
  assert.equal(staffWorkspaceStateFor(assigned).mayOfferSiteScopedWrites, true);
  assert.equal(staffWorkspaceStateFor(assigned).mayOfferPlanWrites, false);
});
