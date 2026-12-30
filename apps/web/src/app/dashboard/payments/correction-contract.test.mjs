import assert from "node:assert/strict";
import test from "node:test";

import {
  cashMovement, cashStillDue, correctionLinkTexts, minorFromPrice, parseCorrectionReadOutcome, parseCorrectionReadRequest, parsePaymentCorrection,
} from "./correction-contract.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const answer = (overrides = {}) => ({
  payment: {
    id: id(1), amountMinor: "35000", recordedBy: { email: "staff@example.test" }, reversal: { reason: "Erreur", reversedAt: "2026-12-01T10:00:00.000Z" },
    cashReturn: { status: "pending", heldMinor: "35000", dueMinor: "35000", returned: null }, replacesPaymentId: null, replacedByPaymentId: null,
  },
  effect: "membership_cancelled",
  terms: { planId: id(2), planName: "Mensuel", startDate: "2026-12-01", endDate: "2026-12-31", priceMinor: "35000" },
  replacement: { terms: "new", blocked: null, plans: [{ id: id(2), name: "Mensuel", price: "300.00", months: 1 }] },
  people: [{ staffMembershipId: id(3), name: null, role: "owner", self: true }],
  ...overrides,
});

test("the money asked follows every line of the correction table", () => {
  for (const [total, held, kind, amountMinor] of [
    ["30000", "35000", "return", "5000"], ["30000", "0", "collect", "30000"], ["40000", "35000", "collect", "5000"],
    ["40000", "0", "collect", "40000"], ["35000", "35000", "none", "0"],
  ]) assert.deepEqual(cashMovement(total, held), { kind, amountMinor });
  assert.deepEqual(["300.00", "0.50", "0.00"].map(minorFromPrice), ["30000", "50", "0"]);
});

test("a correction keeps only the shown fields and reads its own answer again", () => {
  const correction = parsePaymentCorrection(answer(), id(1));
  assert.doesNotMatch(JSON.stringify(correction), /staff@example|recordedBy|reversedAt/);
  const outcome = { result: "ready", correction, timeZone: "Africa/Casablanca" };
  assert.deepEqual(parseCorrectionReadOutcome(JSON.parse(JSON.stringify(outcome)), id(1)), outcome);
  const active = parsePaymentCorrection(answer({ payment: { ...answer().payment, reversal: null, cashReturn: null }, replacement: null, people: [] }), id(1));
  assert.equal(active.payment.reversal, null);
});

test("an answer for another payment or with an unknown choice is refused", () => {
  assert.throws(() => parsePaymentCorrection(answer(), id(9)));
  for (const broken of [{ effect: "deleted" }, { replacement: { terms: "new", blocked: "later", plans: [] } }, { people: null },
    { terms: { ...answer().terms, startDate: "2026-02-31" } }, { payment: { ...answer().payment, cashReturn: { status: "pending", heldMinor: "-1", dueMinor: "0", returned: null } } }]) {
    assert.throws(() => parsePaymentCorrection(answer(broken), id(1)));
  }
});

test("a row is marked only for money known to be due", () => {
  const listed = { replacesPaymentId: null, replacedByPaymentId: null, cashDueMinor: "5000", cashReturnTracked: true };
  assert.equal(cashStillDue(listed), "5000");
  assert.equal(cashStillDue({ ...listed, cashDueMinor: "0" }), null);
  assert.equal(cashStillDue({ ...listed, cashReturnTracked: false }), null, "nobody noted the money of an old cancellation");
  assert.equal(cashStillDue({ ...listed, cashReturnTracked: false, replacedByPaymentId: id(4) }), "5000");
  assert.equal(cashStillDue(null), null);
});

test("both payments of a correction name each other", () => {
  const listed = { replacesPaymentId: null, replacedByPaymentId: null, cashDueMinor: "0", cashReturnTracked: true };
  assert.deepEqual(correctionLinkTexts({ ...listed, replacesPaymentId: "abcdef12-0000-4000-8000-000000000001" }), ["Remplace le reçu abcdef12"]);
  assert.deepEqual(correctionLinkTexts({ ...listed, replacedByPaymentId: "12abcdef-0000-4000-8000-000000000001" }), ["Remplacé par le reçu 12abcdef"]);
  assert.deepEqual(correctionLinkTexts(null), []);
});

test("a read needs two identifiers", () => {
  assert.deepEqual(parseCorrectionReadRequest({ organizationId: id(5), paymentId: id(1), extra: 1 }), { organizationId: id(5), paymentId: id(1) });
  for (const input of [null, {}, { organizationId: id(5), paymentId: "../me" }]) assert.equal(parseCorrectionReadRequest(input), null);
});
