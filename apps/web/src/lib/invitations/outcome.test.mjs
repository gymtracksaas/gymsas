import test from "node:test";
import assert from "node:assert/strict";

import {
  acceptInvitationDisposition,
  inviteScreenStateFor,
  inviteScreenStateForAccept,
  invitationDisposition,
  invitationSummaryLines,
  resolveInvitationDisposition,
} from "./outcome.ts";

const TOKEN = "r".repeat(43);

const RESOLVED = {
  status: "resolved",
  invitation: {
    organization: { id: "org-1", name: "Atlas Gym", status: "provisioning" },
    targetEmail: "new.owner@example.com",
    targetRole: "owner",
    expiresAt: "2026-12-01T10:00:00.000Z",
  },
};

const ACCEPTED = {
  status: "accepted",
  membership: { organizationId: "org-1", membershipId: "mem-1", role: "owner" },
};

/** Every status the UI can receive, with its expected token disposition. */
const MATRIX = [
  ["resolved", "preserve"],
  ["accepted", "clear"],
  ["account-unconfirmed", "preserve"],
  ["invalid", "clear"],
  ["unauthenticated", "preserve"],
  ["unavailable", "preserve"],
  ["failed", "preserve"],
];

test("only acceptance or a terminal INVITATION_INVALID clears the pending token", () => {
  for (const [status, expected] of MATRIX) {
    assert.equal(invitationDisposition(status), expected, status);
  }
});

test("resolve results preserve the token for every non-terminal outcome", () => {
  assert.equal(resolveInvitationDisposition(RESOLVED), "preserve");
  for (const status of ["account-unconfirmed", "unauthenticated", "unavailable", "failed"]) {
    assert.equal(resolveInvitationDisposition({ status }), "preserve", status);
  }
  assert.equal(resolveInvitationDisposition({ status: "invalid" }), "clear");
});

test("accept results clear the token on success and on a terminal invalid verdict only", () => {
  assert.equal(acceptInvitationDisposition(ACCEPTED), "clear");
  assert.equal(acceptInvitationDisposition({ status: "invalid" }), "clear");
  for (const status of ["account-unconfirmed", "unauthenticated", "unavailable", "failed"]) {
    assert.equal(acceptInvitationDisposition({ status }), "preserve", status);
  }
});

test("ACCOUNT_UNCONFIRMED is explicitly preserved, so the invitee can confirm and return", () => {
  assert.equal(resolveInvitationDisposition({ status: "account-unconfirmed" }), "preserve");
  assert.equal(acceptInvitationDisposition({ status: "account-unconfirmed" }), "preserve");
});

test("an unavailable/5xx result is never presented as an invalid invitation", () => {
  const state = inviteScreenStateFor({ status: "unavailable" });
  assert.deepEqual(state, { state: "unavailable" });
  assert.notEqual(state.state, "invalid-invitation");
  assert.notEqual(state.state, "no-invitation");
});

test("a forbidden/unauthenticated result never becomes a zero-access conclusion", () => {
  assert.deepEqual(inviteScreenStateFor({ status: "unauthenticated" }), { state: "sign-in-required" });
  assert.deepEqual(inviteScreenStateFor({ status: "failed" }), { state: "failed" });
});

test("resolve statuses map onto the invite screen vocabulary", () => {
  assert.deepEqual(inviteScreenStateFor(RESOLVED), { state: "ready", invitation: RESOLVED.invitation });
  assert.deepEqual(inviteScreenStateFor({ status: "unauthenticated" }), { state: "sign-in-required" });
  assert.deepEqual(inviteScreenStateFor({ status: "account-unconfirmed" }), { state: "confirmation-required" });
  assert.deepEqual(inviteScreenStateFor({ status: "invalid" }), { state: "invalid-invitation" });
  assert.deepEqual(inviteScreenStateFor({ status: "unavailable" }), { state: "unavailable" });
  assert.deepEqual(inviteScreenStateFor({ status: "failed" }), { state: "failed" });
});

test("acceptance failures reuse the same vocabulary", () => {
  assert.deepEqual(inviteScreenStateForAccept("account-unconfirmed"), { state: "confirmation-required" });
  assert.deepEqual(inviteScreenStateForAccept("invalid"), { state: "invalid-invitation" });
  assert.deepEqual(inviteScreenStateForAccept("unavailable"), { state: "unavailable" });
  assert.deepEqual(inviteScreenStateForAccept("unauthenticated"), { state: "sign-in-required" });
  assert.deepEqual(inviteScreenStateForAccept("failed"), { state: "failed" });
});

test("no screen state ever carries the raw token", () => {
  const results = [
    RESOLVED,
    ACCEPTED,
    { status: "account-unconfirmed" },
    { status: "invalid" },
    { status: "unauthenticated" },
    { status: "unavailable" },
    { status: "failed" },
  ];
  for (const result of results) {
    assert.equal(JSON.stringify(inviteScreenStateFor(result)).includes(TOKEN), false);
    assert.equal(JSON.stringify(result).includes(TOKEN), false);
  }
});

test("rendered invitation detail uses only backend-returned fields", () => {
  const lines = invitationSummaryLines(RESOLVED.invitation);
  assert.equal(lines.some((line) => line.includes("Atlas Gym")), true);
  assert.equal(lines.some((line) => line.includes("org-1")), true);
  assert.equal(lines.some((line) => line.includes("owner")), true);
  assert.equal(lines.some((line) => line.includes("new.owner@example.com")), true);
  assert.equal(lines.some((line) => line.includes("2026-12-01 10:00:00 UTC")), true);
  assert.equal(lines.some((line) => line.includes(TOKEN)), false);
});

test("the invited address is omitted entirely when the backend did not return one", () => {
  const lines = invitationSummaryLines({ ...RESOLVED.invitation, targetEmail: null });
  assert.equal(lines.some((line) => line.startsWith("Adresse invitée")), false);
  assert.equal(lines.some((line) => line.includes("null")), false);
});

test("an unparsable expiry renders as 'non communiquée' rather than a fabricated date", () => {
  const lines = invitationSummaryLines({ ...RESOLVED.invitation, expiresAt: "whenever" });
  assert.equal(lines.some((line) => line.includes("non communiquée")), true);
});
