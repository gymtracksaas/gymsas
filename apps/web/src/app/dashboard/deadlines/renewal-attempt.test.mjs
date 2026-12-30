import test from "node:test";
import assert from "node:assert/strict";

import { captureRenewalAttempt, renewalAttemptBody } from "./renewal-attempt.ts";

const plan = { id: "00000000-0000-4000-8000-000000000001", price: "300.00", months: 1 };

test("a valid plan and start capture the exact renewal operation", () => {
  assert.deepEqual(captureRenewalAttempt(plan, "2026-11-01", "cash"), {
    planId: plan.id,
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    price: "300.00",
    payment: "cash",
  });
  assert.deepEqual(captureRenewalAttempt({ ...plan, months: 3 }, "2026-11-01", "cash"), {
    planId: plan.id,
    startDate: "2026-11-01",
    endDate: "2027-01-31",
    price: "300.00",
    payment: "cash",
  });
});

test("an invalid plan, start or price captures nothing", () => {
  for (const [badPlan, start] of [
    [{ ...plan, id: "nope" }, "2026-11-01"],
    [plan, "2026-11-1"],
    [plan, ""],
    [{ ...plan, price: "300" }, "2026-11-01"],
    [{ ...plan, months: 0 }, "2026-11-01"],
  ]) {
    assert.equal(captureRenewalAttempt(badPlan, start, "cash"), null, JSON.stringify(badPlan));
  }
});

test("the request body is a pure function of the captured attempt and pin", () => {
  const attempt = captureRenewalAttempt(plan, "2026-11-01", "cash");
  assert.ok(attempt);
  assert.deepEqual(renewalAttemptBody(attempt, null), {
    planId: plan.id,
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    price: "300.00",
    payment: "cash",
  });
  assert.deepEqual(renewalAttemptBody(attempt, "5614"), {
    planId: plan.id,
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    price: "300.00",
    payment: "cash",
    pin: "5614",
  });
  const later = captureRenewalAttempt(plan, "2026-11-01", "later");
  assert.deepEqual(renewalAttemptBody(later, "5614"), {
    planId: plan.id,
    startDate: "2026-11-01",
    endDate: "2026-11-30",
    price: "300.00",
    payment: "later",
  }, "an unpaid renewal never sends a code");
  const again = captureRenewalAttempt(plan, "2026-11-01", "cash");
  assert.deepEqual(renewalAttemptBody(again, null), renewalAttemptBody(attempt, null),
    "the same captured attempt always produces the same body");
  const edited = captureRenewalAttempt({ ...plan, months: 3 }, "2026-12-15", "cash");
  assert.notDeepEqual(renewalAttemptBody(edited, null), renewalAttemptBody(attempt, null),
    "a different capture is a different body and must not reuse the key");
});

test("a changed price travels beside the normal price of the plan", () => {
  const priceChange = { price: "250.00", reason: "Famille du coach" };
  const body = renewalAttemptBody(captureRenewalAttempt(plan, "2026-11-01", "cash", priceChange), null);
  assert.deepEqual([body.price, body.priceChange], ["300.00", priceChange]);
  assert.equal("priceChange" in renewalAttemptBody(captureRenewalAttempt(plan, "2026-11-01", "cash"), null), false);
});

test("a chosen offer travels with its own total and stays in the captured attempt", () => {
  const offerId = "00000000-0000-4000-8000-000000000002";
  const quote = { version: "a".repeat(64), lines: [], totalMinor: "25000" };
  const attempt = captureRenewalAttempt({ ...plan, quote }, "2026-11-01", "later", undefined, offerId);
  const body = renewalAttemptBody(attempt, null);
  assert.deepEqual([body.price, body.quoteVersion, body.offerId], ["300.00", quote.version, offerId]);
  assert.deepEqual(renewalAttemptBody(attempt, null), body);
  assert.equal("offerId" in renewalAttemptBody(captureRenewalAttempt(plan, "2026-11-01", "cash"), null), false);
});
