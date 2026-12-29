import test from "node:test";
import assert from "node:assert/strict";
import {
  isGenuinelyUnassignedActiveManager,
  resolveStaffOrganization,
} from "./staff-workspace-routing.ts";

const org = (id, role = "manager", status = "active", sites = []) => ({
  id, name: `Gym ${id}`, role, status, sites,
});
const site = (id) => ({ id, name: `Site ${id}`, timezone: "Africa/Casablanca" });

test("zero verified memberships are distinct from a missing organization selection", () => {
  assert.deepEqual(resolveStaffOrganization([], undefined), { kind: "no-membership" });
  assert.deepEqual(resolveStaffOrganization([], "untrusted"), { kind: "no-membership" });
});

test("single authorized organization resolves from verified context only", () => {
  const only = org("org-a");
  assert.deepEqual(resolveStaffOrganization([only], undefined), { kind: "selected", organization: only });
  assert.deepEqual(resolveStaffOrganization([only], "org-a"), { kind: "selected", organization: only });
  assert.deepEqual(resolveStaffOrganization([only], "foreign"), { kind: "invalid" });
});

test("multiple organizations require an exact validated selection", () => {
  const a = org("org-a", "owner");
  const b = org("org-b", "manager");
  const options = [a, b];
  assert.deepEqual(resolveStaffOrganization(options, undefined), { kind: "choose" });
  assert.deepEqual(resolveStaffOrganization(options, "org-a"), { kind: "selected", organization: a });
  assert.deepEqual(resolveStaffOrganization(options, "org-b"), { kind: "selected", organization: b });
  assert.deepEqual(resolveStaffOrganization(options, "org-c"), { kind: "invalid" });
});

test("repeated, empty and whitespace-padded selections cannot select an organization", () => {
  for (const options of [[org("org-a")], [org("org-a"), org("org-b")]]) {
    for (const requested of [[], ["org-a"], ["org-a", "org-b"], ["org-a", "org-a"], "", " org-a", "org-a "]) {
      assert.deepEqual(resolveStaffOrganization(options, requested), { kind: "invalid" },
        `invalid selection ${JSON.stringify(requested)}`);
    }
  }
});

test("no-sites recovery is only for active Managers with zero operational sites", () => {
  const eligible = org("m", "manager", "active", []);
  assert.equal(isGenuinelyUnassignedActiveManager(eligible), true);
  for (const candidate of [
    org("m", "manager", "active", [site("s")]),
    org("m", "manager", "suspended", []),
    org("m", "manager", "provisioning", []),
    org("o", "owner", "active", []),
    org("o", "owner", "suspended", [site("s")]),
    org("o", "owner", "provisioning", []),
    // A custom role is not a Manager and must not receive Manager recovery copy.
    org("c", "custom", "active", []),
    org("c", "custom", "active", [site("s")]),
  ]) {
    assert.equal(isGenuinelyUnassignedActiveManager(candidate), false, JSON.stringify(candidate));
  }
});

// GYM-59 Fix 04: multi-organization identity and direct-recovery boundaries.
test("GYM-59 Fix 04: malformed selection values are never accepted as organization IDs", () => {
  const organizations = [org("org-a"), org("org-b")];
  for (const requested of [null, 0, false, {}, ["org-a"], ["org-a", "org-a"]]) {
    assert.deepEqual(resolveStaffOrganization(organizations, requested), { kind: "invalid" });
  }
});
