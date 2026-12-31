import assert from "node:assert/strict";
import test from "node:test";
import { insuranceStatusText, parseInsuranceHistory, parseInsuranceSummary } from "./insurance-contracts.ts";

const id = "11111111-1111-4111-8111-111111111111";
const paymentId = "22222222-2222-4222-8222-222222222222";

test("reads insurance state without inventing dates", () => {
  assert.deepEqual(parseInsuranceSummary({ status: "unpaid", endsOn: null }), { status: "unpaid", endsOn: null });
  assert.match(insuranceStatusText(parseInsuranceSummary({ status: "lifetime", endsOn: null })), /à vie/);
  assert.match(insuranceStatusText(parseInsuranceSummary({ status: "expired", endsOn: "2029-02-28" })), /expirée/);
  assert.throws(() => parseInsuranceSummary({ status: "paid", endsOn: "2029-02-29" }));
  assert.throws(() => parseInsuranceSummary({ status: "lifetime", endsOn: "2029-02-28" }));
});

test("announces an insurance that is paid but starts later without claiming cover today", () => {
  const expired = parseInsuranceSummary({ status: "expired", endsOn: "2028-03-14", nextStartsOn: "2028-07-12" });
  assert.deepEqual(expired, { status: "expired", endsOn: "2028-03-14", nextStartsOn: "2028-07-12" });
  assert.match(insuranceStatusText(expired), /^Assurée à partir du .*2028/);
  assert.match(insuranceStatusText(parseInsuranceSummary({ status: "unpaid", endsOn: null, nextStartsOn: "2028-07-12" })), /^Assurée à partir du/);
  assert.match(insuranceStatusText(parseInsuranceSummary({ status: "paid", endsOn: "2028-03-14", nextStartsOn: "2028-03-15" })), /^Assurée jusqu’au .*, puis dès le /);
  assert.match(insuranceStatusText(parseInsuranceSummary({ status: "unpaid", endsOn: null, nextStartsOn: null })), /Non assurée/);
  assert.throws(() => parseInsuranceSummary({ status: "unpaid", endsOn: null, nextStartsOn: "2028-02-30" }));
});

test("accepts bounded paid and cancelled history with redacted payment data", () => {
  const item = { id, kind: "yearly", startsOn: "2028-02-29", endsOn: "2029-02-28", cancelled: true, paymentId, priceMinor: "12500" };
  assert.deepEqual(parseInsuranceHistory({ items: [item], nextAfterId: null }), { items: [item], nextAfterId: null });
  const numbered = { ...item, receiptNumber: "107" };
  assert.deepEqual(parseInsuranceHistory({ items: [numbered], nextAfterId: null }).items, [numbered]);
  const redacted = { ...item, paymentId: null, priceMinor: null };
  assert.deepEqual(parseInsuranceHistory({ items: [redacted], nextAfterId: null }).items, [redacted]);
  assert.throws(() => parseInsuranceHistory({ items: [{ ...item, priceMinor: "0" }], nextAfterId: null }));
  assert.throws(() => parseInsuranceHistory({ items: [{ ...item, endsOn: "2028-02-28" }], nextAfterId: null }));
  assert.throws(() => parseInsuranceHistory({ items: [item], nextAfterId: id }));
  assert.throws(() => parseInsuranceHistory({ items: Array(21).fill(item), nextAfterId: id }));
});
