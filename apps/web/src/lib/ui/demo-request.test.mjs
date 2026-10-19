import test from "node:test";
import assert from "node:assert/strict";

import {
  DEMO_REQUEST_FIELD_SPECS,
  DEMO_REQUEST_PAGE_COPY,
  DEMO_REQUEST_SUCCESS_COPY,
  conflictMessage,
  fieldErrorMessage,
  payloadTooLargeMessage,
  rateLimitMessage,
  serviceFailureMessage,
  submitButtonLabel,
  unknownFieldMessage,
} from "./demo-request.ts";

test("the four fields carry labels, autocomplete tokens and unique ids", () => {
  assert.deepEqual(
    DEMO_REQUEST_FIELD_SPECS.map((field) => field.name),
    ["fullName", "email", "phone", "gymName"],
  );
  const ids = new Set();
  for (const field of DEMO_REQUEST_FIELD_SPECS) {
    assert.ok(field.label.length > 0, field.name);
    assert.ok(field.autoComplete.length > 0, field.name);
    assert.ok(field.placeholder.length > 0, field.name);
    assert.equal(ids.has(field.id), false, field.id);
    ids.add(field.id);
  }
  assert.equal(DEMO_REQUEST_FIELD_SPECS[1].type, "email");
  assert.equal(DEMO_REQUEST_FIELD_SPECS[2].type, "tel");
});

test("page copy describes a review request, not a booked appointment", () => {
  assert.equal(DEMO_REQUEST_PAGE_COPY.title, "Demander une démo");
  assert.match(DEMO_REQUEST_PAGE_COPY.lead, /examinerons/i);
  assert.match(DEMO_REQUEST_PAGE_COPY.note, /aucun rendez-vous n’est confirmé/i);
  assert.match(DEMO_REQUEST_SUCCESS_COPY.description, /recontactera/i);
  assert.match(DEMO_REQUEST_SUCCESS_COPY.description, /Aucun rendez-vous n’est confirmé/i);
  assert.equal(/e-mail de confirmation/i.test(DEMO_REQUEST_SUCCESS_COPY.description), false);
});

test("fixed messages never include a submitted value", () => {
  assert.match(unknownFieldMessage(), /non pris en charge/i);
  assert.match(conflictMessage(), /déjà été utilisée/i);
  assert.match(payloadTooLargeMessage(), /trop volumineuse/i);
  assert.match(serviceFailureMessage(), /pas pu confirmer/i);
  assert.match(serviceFailureMessage(), /ne sera pas dupliquée/i);
  assert.equal(serviceFailureMessage().includes("@"), false);
});

test("rate limit copy reports bounded minutes", () => {
  assert.match(rateLimitMessage(30), /dans 1 minute/);
  assert.match(rateLimitMessage(600), /dans 10 minutes/);
  assert.match(rateLimitMessage(0), /dans 1 minute/);
});

test("field error copy is specific and fixed", () => {
  assert.match(fieldErrorMessage("fullName", "REQUIRED"), /obligatoire/i);
  assert.match(fieldErrorMessage("email", "INVALID"), /e-mail valide/i);
  assert.match(fieldErrorMessage("phone", "INVALID"), /téléphone valide/i);
  assert.match(fieldErrorMessage("gymName", "TOO_LONG"), /trop long/i);
});

test("submit label describes the in-flight state", () => {
  assert.equal(submitButtonLabel(false), "Envoyer ma demande");
  assert.equal(submitButtonLabel(true), "Envoi en cours…");
});
