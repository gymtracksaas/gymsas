import test from "node:test";
import assert from "node:assert/strict";

import {
  canDeactivateStaff,
  deactivateStaffResponseValidator,
  staffAccountRoleLabel,
  staffDetailHref,
  staffDisplayLabel,
  staffFailureMessage,
  staffListHref,
  staffMemberResponseValidator,
  staffPageResponseValidator,
  staffRoleDetailLabel,
  staffRowRoleLabel,
  staffRows,
  staffSiteAccessLabel,
  staffStateLabel,
  validateCreateStaffOutcome,
  validateStaffAssignmentPreview,
  updateStaffAssignmentResponseValidator,
  validateStaffMember,
  validateStaffPage,
} from "./contracts.ts";

const ORG = "00000000-0000-4000-8000-000000000001";
const OTHER_ORG = "00000000-0000-4000-8000-000000000002";
const SITE_A = "00000000-0000-4000-8000-000000000021";
const STAFF = {
  id: "00000000-0000-4000-8000-000000000033",
  organizationId: ORG,
  authUserId: "00000000-0000-4000-8000-000000000012",
  displayName: "Yassine Staff",
  contactEmail: "yassine@example.test",
  customRoleId: null,
  customRoleName: null,
  role: "manager",
  status: "active",
  revokedAt: null,
  siteIds: [SITE_A],
  assignmentRevision: 1,
  createdAt: "2026-10-12T12:00:00.000Z",
};
const DEACTIVATED = {
  ...STAFF,
  status: "deactivated",
  revokedAt: "2026-10-18T08:00:00.000Z",
  siteIds: [],
};

test("staff validators accept the canonical resource and bounded page contract", () => {
  assert.deepEqual(validateStaffMember(STAFF), STAFF);
  assert.deepEqual(validateStaffMember(DEACTIVATED), DEACTIVATED);
  assert.deepEqual(validateStaffPage({ items: [STAFF], limit: 25, offset: 0, hasMore: false }), {
    items: [STAFF], limit: 25, offset: 0, hasMore: false,
  });
});

test("staff responses bind organization and identity and drop unknown fields", () => {
  const response = { ...STAFF, email: "leak@example.test", internalNote: "must not reach the UI" };
  assert.deepEqual(staffMemberResponseValidator(ORG, STAFF.id)(response), STAFF);
  assert.throws(() => staffMemberResponseValidator(OTHER_ORG, STAFF.id)(STAFF));
  assert.throws(() => staffMemberResponseValidator(ORG, "00000000-0000-4000-8000-000000000034")(STAFF));
});

test("staff page response enforces requested bounds and organization per item", () => {
  const validate = staffPageResponseValidator(ORG, 25, 0);
  assert.deepEqual(validate({ items: [STAFF], limit: 25, offset: 0, hasMore: false }), {
    items: [STAFF], limit: 25, offset: 0, hasMore: false,
  });
  assert.throws(() => validate({ items: [STAFF], limit: 50, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [STAFF], limit: 25, offset: 25, hasMore: false }));
  assert.throws(() => validate({ items: Array(26).fill(STAFF), limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validate({
    items: [{ ...STAFF, organizationId: OTHER_ORG }],
    limit: 25,
    offset: 0,
    hasMore: false,
  }));
});

test("staff validators reject malformed state, ids, and envelopes", () => {
  for (const invalid of [
    { ...STAFF, organizationId: "foreign" },
    { ...STAFF, role: "cashier" },
    { ...STAFF, status: "deleted" },
    { ...STAFF, siteIds: [7] },
    { ...STAFF, siteIds: ["00000000-0000-0000-0000-000000000021"] },
    { ...STAFF, assignmentRevision: 0 },
    { ...STAFF, assignmentRevision: 1.5 },
    { ...STAFF, customRoleId: "foreign" },
    { ...STAFF, revokedAt: "2026-10-18T08:00:00.000Z" }, // active must not carry a revocation
    { ...DEACTIVATED, revokedAt: null }, // deactivated must carry one
    { ...DEACTIVATED, revokedAt: "2026-04-31T10:00:00Z" },
    { ...DEACTIVATED, revokedAt: "not-a-timestamp" },
  ]) assert.throws(() => validateStaffMember(invalid));
  assert.throws(() => validateStaffPage({ items: [null], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validateStaffPage({ items: [], limit: 25, offset: 0, hasMore: "no" }));
});

test("a custom-role staff member is accepted as null and never presented as a Manager", () => {
  // GYM-81 leaves role null for a custom-role membership; it must not be
  // rejected as malformed, and must not be labelled a Manager.
  const custom = { ...STAFF, role: null };
  assert.equal(validateStaffMember(custom).role, null);
  assert.equal(staffAccountRoleLabel(custom), "Compte avec un rôle personnalisé");
  assert.equal(staffRoleDetailLabel(custom), "Rôle personnalisé");
  assert.notEqual(staffAccountRoleLabel(custom), "Compte Manager");
  // The legacy labels are unchanged.
  assert.equal(staffAccountRoleLabel(STAFF), "Compte Manager");
  assert.equal(staffAccountRoleLabel({ ...STAFF, role: "owner" }), "Compte propriétaire");
  assert.equal(staffRoleDetailLabel({ ...STAFF, role: "owner" }), "Propriétaire (protégé)");
});

test("deactivation outcome must be the deactivated account in the expected organization", () => {
  const validate = deactivateStaffResponseValidator(ORG, STAFF.id);
  assert.deepEqual(validate({ staff: DEACTIVATED, changed: true }), { staff: DEACTIVATED, changed: true });
  assert.deepEqual(validate({ staff: DEACTIVATED, changed: false }), { staff: DEACTIVATED, changed: false });
  // A response that still reports the account active means the revoke did not happen.
  assert.throws(() => validate({ staff: STAFF, changed: true }));
  assert.throws(() => validate({ staff: DEACTIVATED, changed: "yes" }));
  assert.throws(() => validate({ staff: { ...DEACTIVATED, organizationId: OTHER_ORG }, changed: true }));
  assert.throws(() => validate({ staff: { ...DEACTIVATED, id: "00000000-0000-4000-8000-000000000034" }, changed: true }));
});

test("only an Owner can be offered the Deactivate control, and only while active", () => {
  const activeOwner = { id: ORG, name: "Gym", role: "owner", status: "active", sites: [] };
  const activeManager = { ...activeOwner, role: "manager" };
  assert.equal(canDeactivateStaff(activeOwner, STAFF), true);
  // A custom-role staff member is ordinary deactivatable staff (GYM-81).
  assert.equal(canDeactivateStaff(activeOwner, { ...STAFF, role: null }), true);
  // Self / sole protected Owner, a Manager viewer, a deactivated account, and an
  // inactive organization must never expose the destructive control.
  assert.equal(canDeactivateStaff(activeOwner, { ...STAFF, role: "owner" }), false);
  assert.equal(canDeactivateStaff(activeOwner, DEACTIVATED), false);
  assert.equal(canDeactivateStaff(activeManager, STAFF), false);
  assert.equal(canDeactivateStaff({ ...activeOwner, status: "suspended" }, STAFF), false);
  assert.equal(canDeactivateStaff({ ...activeOwner, status: "provisioning" }, STAFF), false);
});

test("staff state and failure copy stay truthful and distinct", () => {
  assert.equal(staffStateLabel(STAFF), "Actif");
  assert.equal(staffStateLabel(DEACTIVATED), "Désactivé");
  const messages = [
    "unauthenticated", "forbidden", "validation", "not-found",
    "organization-inactive", "conflict", "uncertain-mutation",
    "contract-error", "unavailable",
  ].map(staffFailureMessage);
  assert.equal(new Set(messages).size, messages.length);
  assert.match(staffFailureMessage("not-found"), /pas disponible dans la salle choisie/i);
  assert.match(staffFailureMessage("organization-inactive"), /lecture seule/i);
  assert.match(staffFailureMessage("unavailable"), /temporairement indisponible/i);
});

test("a custom role label is displayed but never becomes a Manager claim", () => {
  const custom = { ...STAFF, role: null, customRoleName: "Front desk" };
  assert.equal(staffRoleDetailLabel(custom), "Rôle personnalisé : Front desk");
  assert.equal(staffDisplayLabel(custom), "Yassine Staff");
  assert.equal(staffDisplayLabel({ ...custom, displayName: null }), "yassine@example.test");
  assert.equal(staffDisplayLabel({ ...custom, displayName: null, contactEmail: null }), "Compte avec un rôle personnalisé");
});

test("staff creation outcome accepts only the two durable statuses", () => {
  const operationId = "00000000-0000-4000-8000-000000000099";
  assert.deepEqual(validateCreateStaffOutcome({ operationId, status: "provisioned" }), {
    operationId, status: "provisioned",
  });
  assert.deepEqual(validateCreateStaffOutcome({ operationId, status: "reconciliation_required" }), {
    operationId, status: "reconciliation_required",
  });
  for (const invalid of [
    null,
    { operationId, status: "created" },
    { operationId: "not-a-uuid", status: "provisioned" },
    { status: "provisioned" },
  ]) assert.throws(() => validateCreateStaffOutcome(invalid));
  // Unknown response fields never reach the UI, so a leaked credential field
  // cannot be rendered even if a broken server added one.
  assert.deepEqual(
    validateCreateStaffOutcome({ operationId, status: "provisioned", temporaryPassword: "secret" }),
    { operationId, status: "provisioned" },
  );
});

test("assignment preview only accepts the bound, exact shape", () => {
  const preview = {
    staffMembershipId: STAFF.id,
    organizationId: ORG,
    sourceRevision: 3,
    currentRole: { id: "00000000-0000-4000-8000-000000000081", name: "Desk", effectivePermissions: ["members.read"] },
    proposedRole: { id: "00000000-0000-4000-8000-000000000082", name: "Front desk", effectivePermissions: ["plans.read"] },
    currentSiteIds: [SITE_A],
    proposedSiteIds: [],
    addedSiteIds: [],
    removedSiteIds: [SITE_A],
    effectiveAdded: ["plans.read"],
    effectiveRemoved: ["members.read"],
    intent: "00000000-0000-4000-8000-000000000099",
    expiresAt: "2026-10-23T09:00:00.000Z",
  };
  assert.deepEqual(validateStaffAssignmentPreview(preview), preview);
  assert.throws(() => validateStaffAssignmentPreview({ ...preview, sourceRevision: 0 }));
  assert.throws(() => validateStaffAssignmentPreview({ ...preview, intent: "not-a-uuid" }));
  assert.throws(() => validateStaffAssignmentPreview({ ...preview, proposedSiteIds: [7] }));
  assert.throws(() => validateStaffAssignmentPreview({ ...preview, currentRole: { id: null } }));
});

test("reassignment outcome must carry the same employee and a boolean change flag", () => {
  const validate = updateStaffAssignmentResponseValidator(ORG, STAFF.id);
  assert.deepEqual(validate({ staff: { ...STAFF, assignmentRevision: 2 }, changed: true }), {
    staff: { ...STAFF, assignmentRevision: 2 }, changed: true,
  });
  assert.throws(() => validate({ staff: STAFF, changed: "yes" }));
  assert.throws(() => validate({ staff: { ...STAFF, id: "00000000-0000-4000-8000-000000000034" }, changed: true }));
});

test("staff destinations carry only organization context", () => {
  assert.equal(staffListHref(ORG), `/dashboard/staff?organization=${ORG}`);
  assert.equal(staffDetailHref(STAFF.id, ORG), `/dashboard/staff/${STAFF.id}?organization=${ORG}`);
});

test("staffSiteAccessLabel shows Tous les sites · Propriétaire for active owners and truthful site names otherwise", () => {
  const siteId = (n) => `00000000-0000-4000-8000-0000000000${20 + n}`;
  const sites = [1, 2, 3, 4].map((n) => ({ id: siteId(n), name: `Site ${n}` }));
  const activeOwner = { ...STAFF, role: "owner", status: "active", siteIds: [] };
  const deactivatedOwner = { ...DEACTIVATED, role: "owner", status: "deactivated", siteIds: [] };
  const at = (...siteIds) => ({ ...STAFF, role: null, siteIds });

  assert.equal(staffSiteAccessLabel(activeOwner, sites), "Tous les sites · Propriétaire");
  assert.equal(staffSiteAccessLabel(deactivatedOwner, sites), "Aucun accès à un site");
  assert.equal(staffSiteAccessLabel(at(), sites), "Aucun accès à un site");
  assert.equal(staffSiteAccessLabel(at(siteId(2).toUpperCase(), siteId(1)), sites, 2), "Site 2, Site 1");
  assert.equal(staffSiteAccessLabel(at(...sites.map(({ id }) => id)), sites, 2), "Site 1, Site 2 +2");
  assert.equal(staffSiteAccessLabel(at(...sites.map(({ id }) => id)), sites), "Site 1, Site 2, Site 3, Site 4");
  assert.equal(staffSiteAccessLabel(at(siteId(9), siteId(1)), sites, 2), "Site 1", "a site outside the active list is not counted");
  assert.equal(staffSiteAccessLabel(at(siteId(9)), sites, 2), "Aucun accès à un site");
});

test("a list row names the role and adds the email only when the name does not identify the person", () => {
  assert.equal(staffRowRoleLabel(STAFF), "Manager");
  assert.equal(staffRowRoleLabel({ ...STAFF, role: null, customRoleName: "Front desk" }), "Front desk");
  assert.equal(staffRowRoleLabel({ ...STAFF, role: null, customRoleName: null }), "Rôle personnalisé");
  assert.equal(staffRowRoleLabel({ ...STAFF, role: "owner" }), "Propriétaire");

  const person = (displayName, contactEmail) => ({ ...STAFF, displayName, contactEmail });
  const rows = staffRows([
    person("Sara Demo", "sara.one@example.test"),
    person("Karim Demo", "karim@example.test"),
    person(" sara demo ", null),
    person(null, "unnamed@example.test"),
  ]);
  assert.deepEqual(rows.map(({ name, email }) => [name, email]), [
    ["Sara Demo", "sara.one@example.test"],
    ["Karim Demo", null],
    ["sara demo", "E-mail indisponible"],
    ["Nom indisponible", "unnamed@example.test"],
  ]);
});
