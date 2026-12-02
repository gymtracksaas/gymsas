import test from "node:test";
import assert from "node:assert/strict";

import {
  canCreateRole,
  EMPTY_ROLE_FORM_STATE,
  isSelectablePermission,
  permissionAvailability,
  permissionAvailabilityLabel,
  permissionGroupsOf,
  permissionRequirementLabel,
  roleCreateHref,
  roleDetailHref,
  roleFailureMessage,
  roleForbiddenMessage,
  roleListHref,
  staffRoleDetailResponseValidator,
  staffRolePageResponseValidator,
  staffRoleResponseValidator,
  validateStaffRole,
  validateStaffRoleEditPreview,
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
  requires: [],
  limitation: null,
  ...overrides,
});

const CATALOG = { catalogVersion: 1, items: [permission({})] };

test("role validators accept the canonical definition and bounded page contract", () => {
  assert.deepEqual(validateStaffRole(ROLE), ROLE);
  assert.deepEqual(
    validateStaffRolePage({ items: [ROLE], limit: 25, offset: 0, hasMore: false, catalog: CATALOG }),
    { items: [ROLE], limit: 25, offset: 0, hasMore: false, catalog: CATALOG },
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

test("role edit previews bind the tenant, exact diff, affected identities and expiring intent", () => {
  const preview = {
    roleId: ROLE.id,
    organizationId: ORG,
    sourceRevision: 2,
    proposedPermissions: ["members.read", "plans.read"],
    added: ["plans.read"],
    removed: ["members.create"],
    affectedCount: 1,
    affectedStaff: [{
      membershipId: "00000000-0000-4000-8000-000000000081",
      siteIds: ["00000000-0000-4000-8000-000000000083"],
    }],
    intent: "00000000-0000-4000-8000-000000000084",
    expiresAt: "2026-10-23T12:10:00.000Z",
  };
  assert.deepEqual(validateStaffRoleEditPreview(preview, ORG, ROLE.id), preview);
  for (const invalid of [
    { ...preview, organizationId: OTHER_ORG },
    { ...preview, roleId: "00000000-0000-4000-8000-000000000081" },
    { ...preview, affectedCount: 2 },
    { ...preview, intent: "forged" },
    { ...preview, added: ["members.update"] },
    { ...preview, removed: ["members.create", "members.create"] },
    { ...preview, affectedStaff: [{ ...preview.affectedStaff[0], siteIds: ["foreign"] }] },
  ]) assert.throws(() => validateStaffRoleEditPreview(invalid, ORG, ROLE.id));
});

test("role page response enforces requested bounds and organization per item", () => {
  const validate = staffRolePageResponseValidator(ORG, 25, 0);
  assert.deepEqual(validate({ items: [ROLE], limit: 25, offset: 0, hasMore: false, catalog: CATALOG }), {
    items: [ROLE], limit: 25, offset: 0, hasMore: false, catalog: CATALOG,
  });
  assert.throws(() => validate({ items: [ROLE], limit: 50, offset: 0, hasMore: false, catalog: CATALOG }));
  assert.throws(() => validate({ items: [ROLE], limit: 25, offset: 25, hasMore: false, catalog: CATALOG }));
  assert.throws(() => validate({ items: Array(26).fill(ROLE), limit: 25, offset: 0, hasMore: false, catalog: CATALOG }));
  assert.throws(() =>
    validate({
      items: [{ ...ROLE, organizationId: OTHER_ORG }],
      limit: 25,
      offset: 0,
      hasMore: false,
      catalog: CATALOG,
    }),
  );
  assert.throws(() => validate({ items: [ROLE], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [ROLE], limit: 25, offset: 0, hasMore: false, catalog: { catalogVersion: 0, items: [] } }));
});

test("role detail carries the permission catalogue in the same response", () => {
  const validate = staffRoleDetailResponseValidator(ORG, ROLE.id);
  assert.deepEqual(validate({ ...ROLE, catalog: CATALOG }), { ...ROLE, catalog: CATALOG });
  assert.throws(() => validate(ROLE));
  assert.throws(() => validate({ ...ROLE, catalog: { catalogVersion: 1, items: [permission({ key: "" })] } }));
  assert.throws(() => validate({ ...ROLE, organizationId: OTHER_ORG, catalog: CATALOG }));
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
    { ...catalogue, items: [permission({ requires: "members.read" })] },
    { ...catalogue, items: [permission({ requires: [7] })] },
    { ...catalogue, items: [permission({ limitation: 7 })] },
  ]) {
    assert.throws(() => validateStaffRolePermissionCatalog(invalid));
  }
});

test("the catalogue carries what each operation needs and what it may not do", () => {
  const catalogue = {
    catalogVersion: 1,
    items: [
      permission({ key: "members.read" }),
      permission({ key: "members.create", requires: ["members.read"] }),
      permission({
        key: "memberships.create",
        requires: ["memberships.read", "members.read", "plans.read"],
      }),
      permission({
        key: "memberships.update",
        requires: ["memberships.read"],
        limitation: "Only the recorded status can be changed.",
      }),
    ],
  };
  const validated = validateStaffRolePermissionCatalog(catalogue);
  assert.deepEqual(validated, catalogue);

  // The prerequisites are information: they are shown, they never select a
  // grant, and they never make a definition invalid.
  const byKey = new Map(validated.items.map((item) => [item.key, item]));
  assert.equal(permissionRequirementLabel(byKey.get("members.read")), null);
  assert.equal(
    permissionRequirementLabel(byKey.get("members.create")),
    "Also needs: members.read",
  );
  assert.equal(
    permissionRequirementLabel(byKey.get("memberships.create")),
    "Also needs: memberships.read, members.read, plans.read",
  );
  assert.equal(
    permissionRequirementLabel(byKey.get("memberships.update")),
    "Also needs: memberships.read",
  );
  // The browser keeps no registry of its own: the requirement arrives with the
  // catalogue, and the limit arrives with it too.
  assert.equal(
    byKey.get("memberships.update").limitation,
    "Only the recorded status can be changed.",
  );
});

test("role creation resolves prerequisites from the catalog and describes missing labels", () => {
  const add = permission({ requires: ["members.read", "plans.read", "unknown.read"] });
  const labels = new Map([
    ["members.read", "View members"],
    ["plans.read", "View membership plans"],
  ]);
  assert.equal(
    permissionRequirementLabel(add, labels),
    "Requires View members, View membership plans, another permission that isn’t listed",
  );
  assert.equal(permissionRequirementLabel(permission({}), labels), null);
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
  // An unresolved write is not reported as a failed one: a reload does not
  // prove the write failed, so the Owner is sent to the role directory.
  assert.match(roleFailureMessage("uncertain-mutation"), /could not confirm/i);
  assert.match(roleFailureMessage("uncertain-mutation"), /role directory/i);
  assert.doesNotMatch(roleFailureMessage("uncertain-mutation"), /reload/i);
});

test("a refusal before dispatch names the Owner or the organization, not both", () => {
  const owner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [] };

  // A caller who is not the Owner has no access to role administration.
  assert.match(roleForbiddenMessage(owner, false), /Owner/i);
  assert.match(roleForbiddenMessage({ ...owner, role: "manager" }, false), /Owner/i);
  assert.match(roleForbiddenMessage({ ...owner, role: "custom" }, false), /Owner/i);
  // An Owner whose organization is not active has access, but not a writable
  // organization: that is a different reason and it is named as one.
  for (const status of ["suspended", "provisioning"]) {
    const inactive = roleForbiddenMessage({ ...owner, status }, false);
    assert.match(inactive, /read-only/i);
    assert.doesNotMatch(inactive, /Only the gym Owner/);
  }
  // A refusal the context cannot explain keeps the generic wording.
  assert.match(roleForbiddenMessage(undefined, false), /Owner/i);

  // A refusal the API sent after the request left the browser is not
  // explained by the context: the access changed, and the web says so instead
  // of blaming a reason it cannot prove.
  const changed = roleForbiddenMessage(owner, true);
  assert.match(changed, /access to role management changed/i);
  assert.doesNotMatch(changed, /Only the gym Owner/);
  assert.doesNotMatch(changed, /read-only/i);
});

test("the role form starts from an empty state", () => {
  assert.deepEqual(EMPTY_ROLE_FORM_STATE, { message: null });
});

test("role destinations carry only organization context", () => {
  assert.equal(roleListHref(ORG), `/dashboard/roles?organization=${ORG}`);
  assert.equal(roleDetailHref(ROLE.id, ORG), `/dashboard/roles/${ROLE.id}?organization=${ORG}`);
  assert.equal(roleCreateHref(ORG), `/dashboard/roles/new?organization=${ORG}`);
});
