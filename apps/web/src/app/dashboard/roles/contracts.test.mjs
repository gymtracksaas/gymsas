import test from "node:test";
import assert from "node:assert/strict";

import {
  canCreateRole,
  EMPTY_ROLE_FORM_STATE,
  isSelectablePermission,
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionGroupsOf,
  roleCreateHref,
  roleDetailHref,
  roleFailureMessage,
  roleListHref,
  staffRolePageResponseValidator,
  staffRoleResponseValidator,
  validateStaffRole,
  validateStaffRolePage,
  validateStaffRolePermissionCatalog,
} from "./contracts.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER_ORG = "00000000-0000-4000-8000-000000000002";
const ROLE = {
  id: "00000000-0000-4000-8000-000000000080",
  organizationId: ORG,
  name: "Front desk",
  catalogVersion: 1,
  permissions: ["members.read", "plans.read"],
  createdAt: "2026-10-20T09:00:00.000Z",
};

const permission = (overrides) => ({
  key: "members.read",
  label: "View members",
  group: "Members",
  boundary: "site",
  grantable: true,
  implemented: true,
  activated: false,
  ...overrides,
});

test("role validators accept the canonical definition and bounded page contract", () => {
  assert.deepEqual(validateStaffRole(ROLE), ROLE);
  assert.deepEqual(
    validateStaffRolePage({ items: [ROLE], limit: 25, offset: 0, hasMore: false }),
    { items: [ROLE], limit: 25, offset: 0, hasMore: false },
  );
});

test("role responses bind organization and identity and drop unknown fields", () => {
  const response = { ...ROLE, internalNote: "must not reach the UI" };
  assert.deepEqual(staffRoleResponseValidator(ORG, ROLE.id)(response), ROLE);
  assert.throws(() => staffRoleResponseValidator(OTHER_ORG, ROLE.id)(ROLE));
  assert.throws(() =>
    staffRoleResponseValidator(ORG, "00000000-0000-4000-8000-000000000081")(ROLE),
  );
});

test("role page response enforces requested bounds and organization per item", () => {
  const validate = staffRolePageResponseValidator(ORG, 25, 0);
  assert.deepEqual(validate({ items: [ROLE], limit: 25, offset: 0, hasMore: false }), {
    items: [ROLE], limit: 25, offset: 0, hasMore: false,
  });
  assert.throws(() => validate({ items: [ROLE], limit: 50, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [ROLE], limit: 25, offset: 25, hasMore: false }));
  assert.throws(() => validate({ items: Array(26).fill(ROLE), limit: 25, offset: 0, hasMore: false }));
  assert.throws(() =>
    validate({
      items: [{ ...ROLE, organizationId: OTHER_ORG }],
      limit: 25,
      offset: 0,
      hasMore: false,
    }),
  );
});

test("role validators reject malformed definitions, ids and envelopes", () => {
  for (const invalid of [
    { ...ROLE, id: "not-a-uuid" },
    { ...ROLE, organizationId: "foreign" },
    { ...ROLE, name: "   " },
    { ...ROLE, catalogVersion: 0 },
    { ...ROLE, catalogVersion: 1.5 },
    { ...ROLE, permissions: "members.read" },
    { ...ROLE, permissions: [7] },
    { ...ROLE, createdAt: "not-a-timestamp" },
  ]) {
    assert.throws(() => validateStaffRole(invalid));
  }
  assert.throws(() => validateStaffRolePage({ items: [null], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validateStaffRolePage({ items: [], limit: 25, offset: 0, hasMore: "no" }));
});

test("permission catalogue validation rejects a malformed entry", () => {
  const catalogue = {
    catalogVersion: 1,
    items: [permission({}), permission({ key: "plans.read", label: "View membership plans", group: "Membership plans", boundary: "organization" })],
  };
  assert.deepEqual(validateStaffRolePermissionCatalog(catalogue), catalogue);
  for (const invalid of [
    { ...catalogue, catalogVersion: 0 },
    { ...catalogue, items: {} },
    { ...catalogue, items: [permission({ implemented: "yes" })] },
    { ...catalogue, items: [permission({ activated: "yes" })] },
    { ...catalogue, items: [permission({ grantable: "yes" })] },
    { ...catalogue, items: [permission({ boundary: "gym" })] },
    { ...catalogue, items: [permission({ label: "  " })] },
    { ...catalogue, items: [permission({ group: "" })] },
  ]) {
    assert.throws(() => validateStaffRolePermissionCatalog(invalid));
  }
});

test("unimplemented, implemented-but-disabled and active permissions are three distinct states", () => {
  const ownerOnly = permission({ key: "plans.create", grantable: false, implemented: false });
  const unavailable = permission({ key: "memberships.read", implemented: false });
  const notActivated = permission({ key: "plans.read", activated: false });
  const active = permission({ key: "members.read", activated: true });

  assert.equal(permissionAvailability(ownerOnly), "owner-only");
  assert.equal(permissionAvailability(unavailable), "unavailable");
  assert.equal(permissionAvailability(notActivated), "not-activated");
  assert.equal(permissionAvailability(active), "active");

  // Only an implemented, grantable action may be stored on a new role.
  assert.equal(isSelectablePermission(ownerOnly), false);
  assert.equal(isSelectablePermission(unavailable), false);
  assert.equal(isSelectablePermission(notActivated), true);
  assert.equal(isSelectablePermission(active), true);

  const labels = ["owner-only", "unavailable", "not-activated", "active"].map(
    permissionAvailabilityLabel,
  );
  assert.equal(new Set(labels).size, labels.length);
  assert.match(permissionAvailabilityLabel("not-activated"), /does not enable access/i);
});

test("the catalogue is grouped for rendering without losing the server order", () => {
  const groups = permissionGroupsOf({
    catalogVersion: 1,
    items: [
      permission({ key: "members.read", group: "Members" }),
      permission({ key: "plans.read", group: "Membership plans", boundary: "organization" }),
      permission({ key: "members.create", group: "Members" }),
    ],
  });
  assert.deepEqual(groups.map((group) => group.group), ["Members", "Membership plans"]);
  assert.deepEqual(groups[0].permissions.map((entry) => entry.key), [
    "members.read",
    "members.create",
  ]);
});

test("only an active Owner is offered the create control", () => {
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [] };
  assert.equal(canCreateRole(owner), true);
  assert.equal(canCreateRole({ ...owner, role: "manager" }), false);
  assert.equal(canCreateRole({ ...owner, role: "custom" }), false);
  assert.equal(canCreateRole({ ...owner, status: "suspended" }), false);
  assert.equal(canCreateRole({ ...owner, status: "provisioning" }), false);
});

test("role failure copy stays truthful and distinct", () => {
  const messages = [
    "unauthenticated", "forbidden", "validation", "not-found",
    "organization-inactive", "conflict", "uncertain-mutation",
    "contract-error", "unavailable",
  ].map(roleFailureMessage);
  assert.equal(new Set(messages).size, messages.length);
  assert.match(roleFailureMessage("forbidden"), /Owner/i);
  assert.match(roleFailureMessage("conflict"), /already exists/i);
  assert.match(roleFailureMessage("organization-inactive"), /read-only/i);
  assert.match(roleFailureMessage("unavailable"), /temporarily unavailable/i);
});

test("the role form starts from an empty state", () => {
  assert.deepEqual(EMPTY_ROLE_FORM_STATE, { message: null });
});

test("role destinations carry only organization context", () => {
  assert.equal(roleListHref(ORG), `/dashboard/roles?organization=${ORG}`);
  assert.equal(roleDetailHref(ROLE.id, ORG), `/dashboard/roles/${ROLE.id}?organization=${ORG}`);
  assert.equal(roleCreateHref(ORG), `/dashboard/roles/new?organization=${ORG}`);
});
