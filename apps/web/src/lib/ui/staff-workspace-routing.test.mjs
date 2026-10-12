import test from "node:test";
import assert from "node:assert/strict";
import {
  isGenuinelyUnassignedActiveManager,
  resolveStaffOrganization,
} from "./staff-workspace-routing.ts";

const org = (id) => ({ id, name: id, role: "owner", status: "active", sites: [] });

test("organization routing requires an unambiguous selection for multiple memberships", () => {
  const organizations = [org("org-a"), org("org-b")];
  assert.deepEqual(resolveStaffOrganization([], undefined), { kind: "no-membership" });
  assert.deepEqual(resolveStaffOrganization(organizations, undefined), { kind: "choose" });
  assert.deepEqual(resolveStaffOrganization(organizations, "org-b"), {
    kind: "selected", organization: organizations[1],
  });
  for (const selection of [[], ["org-a"], ["org-a", "org-b"], "", " org-a", "missing"]) {
    assert.deepEqual(resolveStaffOrganization(organizations, selection), { kind: "invalid" });
  }
});

test("one membership is implicit only when the requested ID is absent or exact", () => {
  const organizations = [org("org-a")];
  assert.deepEqual(resolveStaffOrganization(organizations, undefined), {
    kind: "selected", organization: organizations[0],
  });
  assert.equal(resolveStaffOrganization(organizations, "org-a").kind, "selected");
  assert.equal(resolveStaffOrganization(organizations, "org-b").kind, "invalid");
});

test("no-sites recovery applies only to an active Manager with no assigned sites", () => {
  assert.equal(isGenuinelyUnassignedActiveManager({
    id: "m", name: "Manager", role: "manager", status: "active", sites: [],
  }), true);
  for (const organization of [
    { id: "m", name: "Manager", role: "manager", status: "suspended", sites: [] },
    { id: "m", name: "Manager", role: "manager", status: "provisioning", sites: [] },
    { id: "m", name: "Manager", role: "manager", status: "active", sites: [{ id: "s" }] },
    { id: "o", name: "Owner", role: "owner", status: "active", sites: [] },
  ]) assert.equal(isGenuinelyUnassignedActiveManager(organization), false);
});
