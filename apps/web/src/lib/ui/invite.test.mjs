import test from "node:test";
import assert from "node:assert/strict";

import { invitationSummaryLines } from "../invitations/outcome.ts";
import {
  inviteViewFor,
  invitationDetails,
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
  { state: "storage-unavailable" },
  { state: "unavailable" },
  { state: "failed" },
  { state: "ready", invitation: RESOLVED_INVITATION },
];

function view(state, details = []) {
  return inviteViewFor(state, details);
}

test("an ACCOUNT_UNCONFIRMED invitation explains confirmation, not rejection", () => {
  const rendered = view({ state: "confirmation-required" });
  assert.equal(rendered.status, "Confirmation nécessaire");
  assert.match(rendered.heading, /confirmez d’abord votre adresse e-mail/i);
  assert.match(rendered.description, /reste valable/i);
  assert.equal(rendered.steps.length, 3);
  // The invitation survives, so there is a way to re-check once confirmed.
  assert.ok(rendered.actions.some((action) => action.kind === "retry"));
  for (const forbidden of ["expiré", "révoqué", "plus valide", "utilisé"]) {
    assert.equal(
      `${rendered.heading} ${rendered.description}`.toLowerCase().includes(forbidden),
      false,
      `confirmation must not read as "${forbidden}"`,
    );
  }
});

test("a terminal invalid invitation explains expired, replaced, revoked or used", () => {
  const rendered = view({ state: "invalid-invitation" });
  assert.equal(rendered.status, "Non valide");
  assert.equal(rendered.tone, "critical");
  for (const reason of ["expiré", "remplacée", "révoquée", "déjà utilisée"]) {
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

  assert.equal(unavailable.status, "Problème de service");
  assert.equal(unavailable.tone, "caution");
  assert.notEqual(unavailable.tone, invalid.tone, "an outage must not wear the invalid palette");
  assert.notEqual(unavailable.heading, invalid.heading);
  assert.ok(unavailable.actions.some((action) => action.kind === "retry"));
  assert.match(unavailable.description, /n’a pas été refusée/i);

  const serialized = unavailable.description.toLowerCase();
  for (const forbidden of ["expiré", "révoqué", "plus valide", "déjà utilisée"]) {
    assert.equal(serialized.includes(forbidden), false, `an outage must not say "${forbidden}"`);
  }
});

test("a storage-blocked invitation is resumable and never looks invalid", () => {
  const blocked = view({ state: "storage-unavailable" });
  const invalid = view({ state: "invalid-invitation" });

  assert.equal(blocked.status, "Stockage indisponible");
  assert.equal(blocked.tone, "caution");
  assert.notEqual(blocked.tone, invalid.tone, "blocked storage must not wear the invalid palette");
  assert.notEqual(blocked.heading, invalid.heading);
  assert.match(blocked.description, /ni vérifiée ni refusée/i);
  assert.match(blocked.description, /autorisez le stockage/i);
  assert.match(blocked.description, /ouvrez de nouveau le lien d’invitation/i);

  const serialized = `${blocked.heading} ${blocked.description}`.toLowerCase();
  for (const forbidden of ["expiré", "révoqué", "plus valide", "déjà utilisée"]) {
    assert.equal(serialized.includes(forbidden), false, `blocked storage must not say "${forbidden}"`);
  }
});

test("an unexpected rejection is its own state, also retryable and also not a verdict", () => {
  const failed = view({ state: "failed" });
  const unavailable = view({ state: "unavailable" });
  assert.notEqual(failed.heading, unavailable.heading);
  assert.equal(failed.tone, "caution");
  assert.match(failed.description, /n’a pas été refusée/i);
  assert.ok(failed.actions.some((action) => action.kind === "retry"));
});

test("a summary line splits at its first colon, keeping colons inside the value", () => {
  assert.deepEqual(invitationDetails(["Salle: Atlas: Downtown Gym"]), [
    { label: "Salle", value: "Atlas: Downtown Gym" },
  ]);
  // A line with no separator is not a labelled fact and is dropped.
  assert.deepEqual(invitationDetails(["Salle: Atlas", "just text", "", ": orphan"]), [
    { label: "Salle", value: "Atlas" },
  ]);
});

test("a line labelled as a token is dropped rather than rendered", () => {
  const details = invitationDetails([
    `Token: ${TOKEN}`,
    "Salle: Atlas Gym",
    "invitation token: hunter2",
    "Jeton d’invitation: hunter2",
  ]);
  assert.deepEqual(details, [{ label: "Salle", value: "Atlas Gym" }]);
  assert.equal(JSON.stringify(details).includes(TOKEN), false);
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

test("the resolved invitation names the gym, the role and the gym state in French", () => {
  const rendered = view({ state: "ready", invitation: RESOLVED_INVITATION }, SUMMARY_LINES);
  assert.equal(rendered.description, "Acceptez pour rejoindre Atlas Gym avec le rôle Propriétaire. Votre compte sera ajouté à cette salle.");
  assert.deepEqual(rendered.details.map(({ label }) => label), [
    "Salle", "Identifiant de la salle", "Rôle", "État de la salle", "Expire le", "Adresse invitée",
  ]);
  assert.equal(rendered.details[2].value, "Propriétaire");
  assert.equal(rendered.details[3].value, "En préparation");
});
