import assert from "node:assert/strict";
import test from "node:test";

import {
  buildAssignSubscriptionBody, buildCancelPaymentBody, buildGymtrackPlanBody, buildRecordPaymentBody, madToMinor,
  normalizeGymSubscriptionSection, subscriptionErrorMessage,
} from "./admin-subscriptions.ts";
import { AdminApiError } from "./admin-client.ts";
import {
  dateInputValue, formatMad, formatMemberLimit, subscriptionState,
} from "../../app/admin/_components/subscription-text.ts";

const ID = "11111111-1111-4111-8111-111111111111";
const facts = {
  id: ID, planName: "Plan A", trial: false, memberLimit: 300, startsAt: "2026-12-01T00:00:00.000Z", endsAt: null,
};
const plan = { id: ID, name: "Plan A", priceMinor: 12050, durationMonths: 1, memberLimit: 300, active: true };

test("prices are read as exact minor units", () => {
  assert.equal(madToMinor("250"), 25000);
  assert.equal(madToMinor("250.5"), 25050);
  assert.equal(madToMinor(" 0,05 "), 5);
  assert.equal(madToMinor("999999.99"), 99999999);
  for (const refused of ["", "-1", "1.234", "1e3", "12 MAD", "1000000"]) {
    assert.throws(() => madToMinor(refused), /Price/, refused);
  }
  assert.equal(formatMad(25050), "250.50 MAD");
});

test("a plan form refuses values that the API would refuse", () => {
  const valid = { name: " Plan A ", price: "120.50", durationMonths: "12", memberLimit: "300" };
  assert.deepEqual(buildGymtrackPlanBody(valid), { name: "Plan A", priceMinor: 12050, durationMonths: 12, memberLimit: 300 });
  assert.throws(() => buildGymtrackPlanBody({ ...valid, name: " " }), /Plan name/);
  assert.throws(() => buildGymtrackPlanBody({ ...valid, durationMonths: "0" }), /Duration/);
  assert.throws(() => buildGymtrackPlanBody({ ...valid, durationMonths: "1.5" }), /Duration/);
  assert.throws(() => buildGymtrackPlanBody({ ...valid, memberLimit: "0" }), /Member limit/);
});

test("an empty end date is left out, and a trial needs one", () => {
  const input = { id: ID, planId: ID, startsOn: "2026-12-28", endsOn: "", trial: false, replacesCurrent: true };
  assert.deepEqual(buildAssignSubscriptionBody(input), {
    id: ID, planId: ID, startsOn: "2026-12-28", trial: false, replacesCurrent: true,
  });
  assert.throws(() => buildAssignSubscriptionBody({ ...input, trial: true }), /End date/);
  assert.equal(buildAssignSubscriptionBody({ ...input, trial: true, endsOn: "2027-01-10" }).endsOn, "2027-01-10");
  assert.throws(() => buildAssignSubscriptionBody({ ...input, planId: "" }), /Plan/);
});

test("the subscription answer is checked field by field", () => {
  const answer = {
    current: { ...facts, state: "ending_soon" },
    items: [{ ...facts, priceMinor: null, cancelledAt: null }],
    plans: [plan],
  };
  assert.deepEqual(normalizeGymSubscriptionSection(answer), {
    ...answer,
    items: [{ ...facts, priceMinor: null, durationMonths: null, cancelledAt: null }],
    payments: [],
    extensions: [],
    memberCount: 0,
    lastActivityAt: null,
  });
  assert.equal(normalizeGymSubscriptionSection({ current: null, items: [], plans: [] }).current, null);
  assert.throws(() => normalizeGymSubscriptionSection({ ...answer, current: { ...facts, state: "other" } }));
  assert.throws(() => normalizeGymSubscriptionSection({ ...answer, items: [facts] }));
  assert.throws(() => normalizeGymSubscriptionSection({ ...answer, plans: [{ ...plan, active: "yes" }] }));
});

test("known refusals say what to do and an unknown one shows no server text", () => {
  const refusal = (code) => subscriptionErrorMessage(new AdminApiError("raw server text", 409, code));
  assert.match(refusal("SUBSCRIPTION_OVERLAP"), /covers these dates/);
  assert.match(refusal("SUBSCRIPTION_STARTED"), /already started/);
  assert.match(refusal("GYMTRACK_PLAN_NAME_TAKEN"), /already has this name/);
  assert.doesNotMatch(refusal("SOMETHING_ELSE"), /raw server text/);
});

test("states and dates are shown for the gym, not for the server", () => {
  assert.equal(subscriptionState({ state: "expired", trial: true }).label, "Trial ended");
  assert.equal(subscriptionState({ state: "expired", trial: false }).label, "Expired");
  assert.equal(formatMemberLimit(null), "No limit");
  assert.equal(dateInputValue("2026-12-31T23:30:00.000Z", "Asia/Dubai"), "2027-01-01");
  assert.equal(dateInputValue("2026-12-31T23:30:00.000Z", "UTC"), "2026-12-31");
});

test("payment and cancellation builders validate inputs cleanly", () => {
  assert.deepEqual(
    buildRecordPaymentBody({ id: ID, amount: "250.50", paidOn: "2026-12-28", methodNote: " Bank transfer ", newEndsOn: "2027-01-28" }),
    { id: ID, amountMinor: 25050, paidOn: "2026-12-28", methodNote: "Bank transfer", newEndsOn: "2027-01-28" },
  );
  assert.throws(() => buildRecordPaymentBody({ id: ID, amount: "-5", paidOn: "2026-12-28", methodNote: "Cash" }), /Amount/);
  assert.throws(() => buildRecordPaymentBody({ id: ID, amount: "250", paidOn: "2026-12-28", methodNote: " " }), /Method note/);

  assert.deepEqual(
    buildCancelPaymentBody({ reason: " Duplicate entry ", expectedTimelineVersion: "abc123", confirmedEndsOn: "2027-01-31", correctionReason: " Kept second payment " }),
    { reason: "Duplicate entry", expectedTimelineVersion: "abc123", confirmedEndsOn: "2027-01-31", correctionReason: "Kept second payment" },
  );
  assert.throws(() => buildCancelPaymentBody({ reason: " " }), /Reason/);
});
