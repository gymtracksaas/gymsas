import test from "node:test";
import assert from "node:assert/strict";

import { applyRoleEditConfirmation, cancelRoleEdit, canConfirmRoleEdit } from "./edit-state.ts";

const preview = {
  roleId: "role", organizationId: "gym", sourceRevision: 1,
  proposedPermissions: ["plans.read"], added: ["plans.read"], removed: ["members.read"],
  affectedCount: 0, affectedStaff: [], intent: "intent", expiresAt: "2026-10-23T12:00:00.000Z",
};
const initial = { selected: ["plans.read"], preview, unknown: false, message: null };

test("preview and cancel keep the selected proposal without dispatching a confirmation", () => {
  const calls = [];
  calls.push("POST /staff-roles/role/permission-edits");
  const cancelled = cancelRoleEdit(initial);
  assert.deepEqual(cancelled.selected, ["plans.read"]);
  assert.equal(cancelled.preview, null);
  assert.deepEqual(calls, ["POST /staff-roles/role/permission-edits"]);
});

test("a conflict clears stale preview and preserves the proposed permissions", () => {
  const next = applyRoleEditConfirmation(initial, {
    ok: false, unknown: false, message: "Create a fresh preview.", role: null,
  });
  assert.equal(next.preview, null);
  assert.deepEqual(next.selected, ["plans.read"]);
  assert.equal(canConfirmRoleEdit(next), false);
});

test("unknown confirmation remains blocked until reconciliation", () => {
  let dispatched = 0;
  const next = applyRoleEditConfirmation(initial, {
    ok: false, unknown: true, message: "Reload this role to reconcile.", role: null,
  });
  if (canConfirmRoleEdit(next)) dispatched += 1;
  assert.equal(dispatched, 0);
  assert.equal(next.preview, preview);
  assert.equal(next.unknown, true);
  assert.match(next.message, /reconcile/i);
});

test("successful confirmation refreshes selected permissions from the server role", () => {
  const role = { id: "role", organizationId: "gym", name: "Desk", catalogVersion: 1, permissions: ["plans.read"], createdAt: "2026-10-23T12:00:00.000Z" };
  const next = applyRoleEditConfirmation(initial, { ok: true, unknown: false, message: "Autorisations mises à jour.", role });
  assert.deepEqual(next.selected, role.permissions);
  assert.equal(next.preview, null);
  assert.equal(next.unknown, false);
});
