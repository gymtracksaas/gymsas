import test from "node:test";
import assert from "node:assert/strict";

import { invitationSummaryLines } from "../invitations/outcome.ts";
import {
  describeInvitationValue,
  inviteViewFor,
  invitationDetails,
  invitationDetailsWithLabels,
} from "./invite.ts";

/**
 * `/invite` renders one of eight states. Each must be recognisably different:
 * a visitor who is asked to retry must never read their invitation as expired,
 * and a visitor whose account needs email confirmation must not read it as
 * revoked.
 */

const TOKEN = "r".repeat(43);

const RESOLVED_INVITATION = {
  organization: { id: "org-1", name: "Atlas Gym", status: "provisioning" },
  targetEmail: "new.owner@example.com",
  targetRole: "owner",
  expiresAt: "2026-12-01T10:00:00.000Z",
};

const SUMMARY_LINES = invitationSummaryLines(RESOLVED_INVITATION);

const STATES = [
  { state: "loading" },
  { state: "no-invitation" },
  { state: "sign-in-required" },
  { state: "confirmation-required" },
  { state: "invalid-invitation" },
  { state: "unavailable" },
  { state: "failed" },
  { state: "ready", invitation: RESOLVED_INVITATION },
];

function view(state, details = []) {
  return inviteViewFor(state, details);
}

test("every invitation state has a heading, a status label, a tone and a description", () => {
  for (const state of STATES) {
    const rendered = view(state, state.state === "ready" ? SUMMARY_LINES : []);
    assert.equal(rendered.kind, state.state);
    assert.ok(rendered.heading.length > 0, `${state.state} needs a heading`);
    assert.ok(rendered.status.length > 0, `${state.state} needs a status label`);
    assert.ok(rendered.description.length > 0, `${state.state} needs a description`);
    assert.ok(rendered.tone.length > 0);
  }
});

test("no two invitation states share a heading, so they can never be confused", () => {
  const headings = STATES.map((state) => view(state).heading);
  assert.equal(
    new Set(headings).size,
    headings.length,
    `duplicate invitation headings: ${headings.join(" / ")}`,
  );
});

test("an unauthenticated visitor is told the invitation is saved, and offered both ways in", () => {
  const rendered = view({ state: "sign-in-required" });
  assert.equal(rendered.status, "Invitation saved");
  assert.match(rendered.description, /saved in this browser/i);
  const actions = Object.fromEntries(
    rendered.actions.map((action) => [action.kind === "link" ? action.href : action.kind, action]),
  );
  assert.equal(actions["/login"].label, "Sign in");
  assert.equal(actions["/login"].emphasis, "primary");
  assert.equal(actions["/invite/account"].label, "Create account");
});

test("a resolved invitation shows organization, role, status, address and expiry", () => {
  const rendered = view({ state: "ready", invitation: RESOLVED_INVITATION }, SUMMARY_LINES);
  assert.equal(rendered.status, "Invitation ready");
  assert.equal(rendered.tone, "positive");

  const labels = rendered.details.map((detail) => detail.label);
  assert.deepEqual(labels, [
    "Organization",
    "Organization id",
    "Role",
    "Organization status",
    "Expires",
    "Invited address",
  ]);
  const byLabel = Object.fromEntries(rendered.details.map((detail) => [detail.label, detail.value]));
  assert.equal(byLabel.Organization, "Atlas Gym");
  assert.equal(byLabel.Role, "Owner");
  assert.equal(byLabel["Organization status"], "Provisioning");
  assert.equal(byLabel["Invited address"], "new.owner@example.com");
  assert.match(byLabel.Expires, /2026-12-01/);

  assert.deepEqual(rendered.actions, [
    { kind: "accept", label: "Accept invitation", pendingLabel: "Accepting…" },
  ]);
  assert.match(rendered.description, /Atlas Gym/);
});

test("an ACCOUNT_UNCONFIRMED invitation explains confirmation, not rejection", () => {
  const rendered = view({ state: "confirmation-required" });
  assert.equal(rendered.status, "Confirmation needed");
  assert.match(rendered.heading, /confirm your email address/i);
  assert.match(rendered.description, /not been rejected|still valid/i);
  assert.equal(rendered.steps.length, 3);
  // The invitation survives, so there is a way to re-check once confirmed.
  assert.ok(rendered.actions.some((action) => action.kind === "retry"));
  for (const forbidden of ["expired", "revoked", "no longer valid", "used"]) {
    assert.equal(
      `${rendered.heading} ${rendered.description}`.toLowerCase().includes(forbidden),
      false,
      `confirmation must not read as "${forbidden}"`,
    );
  }
});

test("a terminal invalid invitation explains expired, replaced, revoked or used", () => {
  const rendered = view({ state: "invalid-invitation" });
  assert.equal(rendered.status, "Not valid");
  assert.equal(rendered.tone, "critical");
  for (const reason of ["expired", "replaced", "revoked", "already been used"]) {
    assert.ok(
      rendered.description.toLowerCase().includes(reason),
      `the invalid state should mention ${reason}`,
    );
  }
  assert.ok(rendered.actions.some((action) => action.kind === "link" && action.href === "/login"));
});

test("an unavailable invitation is retryable and never looks like an invalid one", () => {
  const unavailable = view({ state: "unavailable" });
  const invalid = view({ state: "invalid-invitation" });

  assert.equal(unavailable.status, "Service problem");
  assert.equal(unavailable.tone, "caution");
  assert.notEqual(unavailable.tone, invalid.tone, "an outage must not wear the invalid palette");
  assert.notEqual(unavailable.heading, invalid.heading);
  assert.ok(unavailable.actions.some((action) => action.kind === "retry"));
  assert.match(unavailable.description, /not been rejected/i);

  const serialized = unavailable.description.toLowerCase();
  for (const forbidden of ["expired", "revoked", "no longer valid", "already been used"]) {
    assert.equal(serialized.includes(forbidden), false, `an outage must not say "${forbidden}"`);
  }
});

test("an unexpected rejection is its own state, also retryable and also not a verdict", () => {
  const failed = view({ state: "failed" });
  const unavailable = view({ state: "unavailable" });
  assert.notEqual(failed.heading, unavailable.heading);
  assert.equal(failed.tone, "caution");
  assert.match(failed.description, /not been rejected/i);
  assert.ok(failed.actions.some((action) => action.kind === "retry"));
});

test("no saved invitation explains that the link must be opened on this device", () => {
  const rendered = view({ state: "no-invitation" });
  assert.equal(rendered.status, "Nothing saved");
  assert.match(rendered.description, /open the invitation link again on this device/i);
  assert.ok(rendered.actions.some((action) => action.kind === "link" && action.href === "/login"));
});

test("the checking state is neutral, not an error", () => {
  const loading = view({ state: "loading" });
  assert.equal(loading.tone, "neutral");
  assert.equal(loading.status, "Checking");
  assert.equal(loading.actions.length, 0);
});

test("a summary line splits at its first colon, keeping colons inside the value", () => {
  assert.deepEqual(invitationDetails(["Organization: Atlas: Downtown Gym"]), [
    { label: "Organization", value: "Atlas: Downtown Gym" },
  ]);
  // A line with no separator is not a labelled fact and is dropped.
  assert.deepEqual(invitationDetails(["Organization: Atlas", "just text", "", ": orphan"]), [
    { label: "Organization", value: "Atlas" },
  ]);
});

test("a line labelled as a token is dropped rather than rendered", () => {
  const details = invitationDetails([
    `Token: ${TOKEN}`,
    "Organization: Atlas Gym",
    "invitation token: hunter2",
  ]);
  assert.deepEqual(details, [{ label: "Organization", value: "Atlas Gym" }]);
  assert.equal(JSON.stringify(details).includes(TOKEN), false);
});

test("machine values are humanised, and anything unknown is passed through", () => {
  assert.equal(describeInvitationValue("Role", "owner"), "Owner");
  assert.equal(describeInvitationValue("Role", "MANAGER"), "Manager");
  assert.equal(describeInvitationValue("Organization status", "suspended"), "Suspended");
  // Unknown vocabulary is never reinterpreted by this layer.
  assert.equal(describeInvitationValue("Role", "regional-lead"), "regional-lead");
  assert.equal(describeInvitationValue("Expires", "2026-12-01 10:00 UTC"), "2026-12-01 10:00 UTC");
  assert.deepEqual(
    invitationDetailsWithLabels(["Role: owner", "Organization status: active"]).map(
      (detail) => detail.value,
    ),
    ["Owner", "Active"],
  );
});

test("no invitation state invents a fact, and a token line can never reach a view", () => {
  for (const state of STATES) {
    // Given only the backend-derived summary lines, no view contains a token…
    const rendered = inviteViewFor(state, [`Token: ${TOKEN}`, ...SUMMARY_LINES]);
    assert.equal(
      JSON.stringify(rendered).includes(TOKEN),
      false,
      `${state.state} must not carry a token`,
    );
    // …and only the resolved state renders the lines it was handed.
    if (state.state !== "ready") {
      assert.equal(rendered.details, undefined, `${state.state} must render no details`);
    }
  }
});

test("only the resolved state renders invitation details", () => {
  for (const state of STATES) {
    const rendered = view(state, SUMMARY_LINES);
    if (state.state === "ready") {
      assert.ok(rendered.details?.length > 0);
    } else {
      assert.equal(rendered.details, undefined, `${state.state} must render no details`);
    }
  }
});