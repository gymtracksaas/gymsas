import test from "node:test";
import assert from "node:assert/strict";

import { cashRecovery, cashRecoveryMessage, cashRecoveryNext, checkoutRetryNotice } from "./checkout-recovery.ts";

test("each cash refusal maps to its own recovery", () => {
  assert.equal(cashRecovery({ code: "CASH_CODE_INVALID" }), "invalid");
  assert.equal(cashRecovery({ code: "CASH_CODE_REQUIRED" }), "required");
  assert.equal(cashRecovery({ code: "CASH_CODE_LOCKED" }), "locked");
  assert.equal(cashRecovery({ code: "FORBIDDEN" }), "permission");
  assert.equal(cashRecovery({ failure: "forbidden" }), "permission", "a refusal decided before dispatch is still a permission recovery");
});

test("unrelated refusals never become a cash recovery", () => {
  assert.equal(cashRecovery({ code: "REAUTH_REQUIRED", failure: "forbidden" }), null, "a password reauthentication is not a role denial");
  assert.equal(cashRecovery({ code: "BUSINESS_CONFLICT", failure: "conflict" }), null);
  assert.equal(cashRecovery({ failure: "unavailable" }), null);
  assert.equal(cashRecovery({}), null);
});

test("each recovery carries one next action", () => {
  assert.equal(cashRecoveryNext("invalid"), "focus-code");
  assert.equal(cashRecoveryNext("required"), "configure");
  assert.equal(cashRecoveryNext("locked"), "wait");
  assert.equal(cashRecoveryNext("permission"), "back-home");
});

test("messages stay in the screen language and name the real cause", () => {
  assert.equal(cashRecoveryMessage("invalid", "fr"), "Code de caisse incorrect. Réessayez.");
  assert.equal(cashRecoveryMessage("required", "fr"), "Votre code de caisse n’est pas configuré.");
  assert.match(cashRecoveryMessage("permission", "fr"), /propriétaire de la salle/);
  assert.equal(cashRecoveryMessage("invalid", "en"), "Incorrect cash code. Try again.");
  assert.match(cashRecoveryMessage("permission", "en"), /gym owner/);
});

test("a refusal that follows an unconfirmed attempt says it may already be recorded", () => {
  const warning = "Une tentative précédente a peut-être été enregistrée. Vérifiez avant de réessayer.";
  const conflict = { code: "BUSINESS_CONFLICT", failure: "conflict", message: "La situation a changé." };
  const locked = { code: "CASH_CODE_LOCKED", message: "ignored" };

  assert.equal(checkoutRetryNotice(conflict, false), "La situation a changé.");
  assert.equal(checkoutRetryNotice(locked, false), cashRecoveryMessage("locked", "fr"));
  assert.equal(checkoutRetryNotice(conflict, true), `La situation a changé. ${warning}`);
  assert.equal(checkoutRetryNotice(locked, true), `${cashRecoveryMessage("locked", "fr")} ${warning}`);
});
