import test from "node:test";
import assert from "node:assert/strict";

import {
  RECOVERY_SECRET_PATTERN,
  newPasswordProblem,
  postPasswordRecovery,
  recoveryCompletionOutcome,
  recoveryRequestOutcome,
  rememberRecoveryEmail,
  rememberedRecoveryEmail,
} from "./password-recovery.ts";

test("the typed email is carried in memory, trimmed", () => {
  rememberRecoveryEmail("  owner@example.ma ");
  assert.equal(rememberedRecoveryEmail(), "owner@example.ma");
});

test("the password rule is checked before the link is used", () => {
  for (const password of ["short", "        ", "a".repeat(73)]) {
    assert.equal(newPasswordProblem(password, password), "Utilisez de 8 à 72 caractères.");
  }
  const accented = "é".repeat(37);
  assert.match(newPasswordProblem(accented, accented) ?? "", /trop long/);
  assert.equal(newPasswordProblem("long-enough-1", "long-enough-2"), "Les deux mots de passe sont différents.");
  assert.equal(newPasswordProblem("long-enough-1", "long-enough-1"), null);
});

test("only a lexically possible secret is offered to the form", () => {
  assert.equal(RECOVERY_SECRET_PATTERN.test("a1".repeat(28)), true);
  for (const value of ["", "short", "token=abc&type=recovery_abcdefgh", "a".repeat(129)]) {
    assert.equal(RECOVERY_SECRET_PATTERN.test(value), false, value);
  }
});

test("only an explicit answer is reported as sent or changed", () => {
  assert.equal(recoveryRequestOutcome({ status: 202, data: null }), "sent");
  assert.equal(recoveryRequestOutcome({ status: 429, data: null }), "limited");
  for (const status of [0, 200, 500, 503]) {
    assert.equal(recoveryRequestOutcome({ status, data: null }), "unavailable");
  }

  assert.equal(recoveryCompletionOutcome({ status: 200, data: { status: "changed" } }), "changed");
  for (const [code, outcome] of [
    ["LINK_INVALID", "invalid_link"],
    ["SAME_PASSWORD", "same_password"],
    ["PASSWORD_NOT_CHANGED", "not_changed"],
    ["PASSWORD_POLICY_REJECTED", "rejected_password"],
    ["RATE_LIMITED", "limited"],
    ["SERVICE_UNAVAILABLE", "unavailable"],
    ["OUTCOME_UNKNOWN", "unknown"],
    ["SOMETHING_ELSE", "unknown"],
  ]) {
    assert.equal(recoveryCompletionOutcome({ status: 503, data: { code } }), outcome, code);
  }
  for (const reply of [{ status: 0, data: null }, { status: 200, data: {} }]) {
    assert.equal(recoveryCompletionOutcome(reply), "unknown");
  }
});

test("a lost or unreadable answer is never a success", async () => {
  for (const fetcher of [
    async () => {
      throw new Error("offline");
    },
    async () => new Response("<html>", { status: 200 }),
  ]) {
    const reply = await postPasswordRecovery("/reset-password/submit", {}, fetcher);
    assert.deepEqual(reply, { status: 0, data: null });
  }
});
