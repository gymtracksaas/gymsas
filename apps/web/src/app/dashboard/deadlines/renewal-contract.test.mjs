import test from "node:test";
import assert from "node:assert/strict";

import { parseRenewalOptions, parseRenewalResult } from "./renewal-contract.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const receipt = {
  membershipId: id(5),
  paymentId: id(21),
  exempt: false,
  member: { id: id(2), firstName: "Amina", lastName: "Idrissi", phone: "0612345678", memberCode: "124", memberNumber: "GT-000123" },
  site: { id: id(3), name: "Downtown" },
  plan: { id: id(4), name: "Mensuel", durationMonths: 1 },
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  nextPaymentDate: "2026-11-30",
  amountMinor: "30000",
  currency: "MAD",
  recordedAt: "2026-11-01T10:30:00.000Z",
};

test("an early renewal defaults to the day after coverage", () => {
  const options = parseRenewalOptions({
    start: "2026-02-01",
    isLate: false,
    expiredOn: null,
    defaultStart: "2026-02-01",
    contiguousStart: "2026-02-01",
    todayStart: "2026-11-29",
    planId: id(4),
    plans: [{ id: id(4), name: "Mensuel", price: "300.00", months: 1 }],
  });
  assert.equal(options.isLate, false);
  assert.equal(options.expiredOn, null);
  assert.equal(options.defaultStart, options.contiguousStart);
  assert.equal(options.plans.length, 1);
});

test("a late renewal defaults to today and reports the expiry date", () => {
  const options = parseRenewalOptions({
    start: "2026-11-29",
    isLate: true,
    expiredOn: "2026-01-31",
    defaultStart: "2026-11-29",
    contiguousStart: "2026-02-01",
    todayStart: "2026-11-29",
    planId: id(4),
    plans: [
      { id: id(4), name: "Mensuel", price: "300.00", months: 1 },
      { id: id(5), name: "Gratuit", price: "0.00", months: 1 },
    ],
  });
  assert.equal(options.isLate, true);
  assert.equal(options.expiredOn, "2026-01-31");
  assert.equal(options.defaultStart, options.todayStart);
  assert.equal(options.plans.some((plan) => plan.price === "0.00"), true);
});

test("a renewal response whose defaults contradict its own signals is rejected", () => {
  const base = {
    start: "2026-11-29",
    isLate: true,
    expiredOn: "2026-01-31",
    defaultStart: "2026-11-29",
    contiguousStart: "2026-02-01",
    todayStart: "2026-11-29",
    planId: id(4),
    plans: [],
  };
  assert.throws(() => parseRenewalOptions({ ...base, start: "2026-02-01" }), "start must equal defaultStart");
  assert.throws(() => parseRenewalOptions({ ...base, isLate: false }), "isLate must match expiredOn");
  assert.throws(() => parseRenewalOptions({ ...base, defaultStart: "2026-02-01" }), "a late default is today");
  for (const bad of [null, [], { ...base, plans: "none" }, { ...base, plans: [{ id: id(4), name: "P", price: "3.0", months: 1 }] },
    { ...base, plans: [{ id: id(4), name: "P", price: "3.00", months: 0 }] }]) {
    assert.throws(() => parseRenewalOptions(bad), JSON.stringify(bad)?.slice(0, 50));
  }
});

test("a paid renewal answer carries the new membership and its receipt", () => {
  const result = parseRenewalResult({ id: id(31), periodId: id(32), receipt }, "cash");
  assert.equal(result.kind, "saved");
  assert.equal(result.id, id(31));
  assert.equal(result.receipt.amountMinor, "30000");
  assert.throws(() => parseRenewalResult({ id: id(31), periodId: id(32) }, "cash"), "a collected renewal always has a receipt");
  assert.throws(() => parseRenewalResult({ id: id(31), periodId: id(32), receipt: { ...receipt, exempt: "no" } }, "cash"));
});

test("an unpaid renewal never shows a receipt, and changed terms are read as such", () => {
  assert.deepEqual(parseRenewalResult({ id: id(31), periodId: id(32), receipt: null }, "later"),
    { kind: "saved", id: id(31), periodId: id(32), receipt: null });
  assert.throws(() => parseRenewalResult({ id: id(31), periodId: id(32), receipt }, "later"));
  const membershipChanged = { planId: id(4), planName: "Mensuel", price: "350.00", startDate: "2026-11-01", endDate: "2026-11-30", planActive: false };
  assert.deepEqual(parseRenewalResult({ membershipChanged }, "later"), { kind: "changed", membershipChanged });
  for (const bad of [{ price: "350" }, { planActive: "no" }, { endDate: "2026-10-30" }, { planName: " " }]) {
    assert.throws(() => parseRenewalResult({ membershipChanged: { ...membershipChanged, ...bad } }, "later"), JSON.stringify(bad));
  }
});

test("each renewal plan keeps its offers", () => {
  const offer = { id: id(40), name: "Rentrée", endsOn: null, priceMinor: "25000",
    quote: { version: "a".repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "25000" }], totalMinor: "25000" } };
  const options = { start: "2026-02-01", isLate: false, expiredOn: null, defaultStart: "2026-02-01", contiguousStart: "2026-02-01", todayStart: "2026-01-29", planId: id(4) };
  const plan = { id: id(4), name: "Mensuel", price: "300.00", months: 1, offers: [offer] };
  assert.deepEqual(parseRenewalOptions({ ...options, plans: [plan] }).plans[0].offers, [offer]);
  assert.throws(() => parseRenewalOptions({ ...options, plans: [{ ...plan, offers: [{ ...offer, priceMinor: "1" }] }] }));
});
