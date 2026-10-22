import test from "node:test";
import assert from "node:assert/strict";

import {
  APPROVAL_COMPLETE_MESSAGE,
  APPROVAL_FAILED_RETRYABLE_MESSAGE,
  APPROVAL_FAILED_TERMINAL_MESSAGE,
  APPROVAL_HELD_MESSAGE,
  APPROVAL_IN_PROGRESS_MESSAGE,
  APPROVAL_RECONCILIATION_MESSAGE,
  APPROVAL_STALLED_MESSAGE,
  describeAdminProvisioningState,
} from "./provisioning-state.ts";

/**
 * The provisioning state an Admin sees (GYM-78).
 *
 * The persisted operation is the only source of truth, and the copy never
 * claims more than the stored state: the organization is provisioning with
 * zero sites, and the credential flow belongs to GYM-79.
 */

const NOW = new Date("2026-10-22T10:00:00Z");

const state = (overrides = {}) => ({
  operationId: "op-1",
  status: "claimed",
  stage: "claimed",
  attempt: 0,
  fence: 0,
  leaseExpiresAt: null,
  organizationId: "org-9",
  ownerCreated: false,
  siteCount: 0,
  failureCode: null,
  retryable: true,
  updatedAt: "2026-10-22T09:00:00.000Z",
  ...overrides,
});

test("an application without an operation has no provisioning state", () => {
  assert.deepEqual(describeAdminProvisioningState(null, NOW), { kind: "not_started" });
});

test("a live lease means an attempt really is running", () => {
  const presentation = describeAdminProvisioningState(
    state({ status: "auth_pending", leaseExpiresAt: "2026-10-22T10:00:30.000Z", retryable: false }),
    NOW,
  );
  assert.equal(presentation.kind, "in_progress");
  assert.equal(presentation.message, APPROVAL_IN_PROGRESS_MESSAGE);
});

test("an expired lease is a stalled attempt that an Admin can retry", () => {
  const presentation = describeAdminProvisioningState(
    state({ leaseExpiresAt: "2026-10-22T09:00:00.000Z" }),
    NOW,
  );
  assert.equal(presentation.kind, "stalled");
  assert.equal(presentation.retryable, true);
  assert.equal(presentation.message, APPROVAL_STALLED_MESSAGE);
});

test("a known failure is reported with the retry the server allows", () => {
  const retryable = describeAdminProvisioningState(
    state({ status: "failed", failureCode: "PROVISIONING_INTERNAL_ERROR", retryable: true }),
    NOW,
  );
  assert.equal(retryable.kind, "failed");
  assert.equal(retryable.retryable, true);
  assert.equal(retryable.message, APPROVAL_FAILED_RETRYABLE_MESSAGE);

  const terminal = describeAdminProvisioningState(
    state({ status: "failed", failureCode: "AUTH_EMAIL_EXISTS", retryable: false }),
    NOW,
  );
  assert.equal(terminal.kind, "failed");
  assert.equal(terminal.retryable, false);
  assert.equal(terminal.message, APPROVAL_FAILED_TERMINAL_MESSAGE);
  // The terminal copy never reveals that the address is already registered.
  assert.ok(!terminal.message.toLowerCase().includes("account"));
  assert.ok(!terminal.message.toLowerCase().includes("email"));
});

test("an unknown outcome is an escalation and never a retry", () => {
  const presentation = describeAdminProvisioningState(
    state({ status: "reconciliation_required", failureCode: "AUTH_OUTCOME_UNKNOWN", retryable: false }),
    NOW,
  );
  assert.equal(presentation.kind, "reconciliation_required");
  assert.equal(presentation.message, APPROVAL_RECONCILIATION_MESSAGE);
});

test("a hold is the security stop and offers nothing", () => {
  const presentation = describeAdminProvisioningState(
    state({ status: "held", retryable: false }),
    NOW,
  );
  assert.equal(presentation.kind, "held");
  assert.equal(presentation.message, APPROVAL_HELD_MESSAGE);
});

test("a completed provisioning never claims an active gym or a sent credential", () => {
  const presentation = describeAdminProvisioningState(
    state({ status: "finalized", stage: "finalized", ownerCreated: true, retryable: false }),
    NOW,
  );
  assert.equal(presentation.kind, "complete");
  assert.equal(presentation.message, APPROVAL_COMPLETE_MESSAGE);
  assert.ok(!presentation.message.toLowerCase().includes("active"));
  assert.ok(!presentation.message.toLowerCase().includes("credential"));
  assert.ok(!presentation.message.toLowerCase().includes("can log in"));
});
