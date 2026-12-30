import test from "node:test";
import assert from "node:assert/strict";

import {
  isRegistrationPlanOptions,
  PLAN_OPTIONS_FILTERS,
  PLAN_OPTIONS_FRESH_MS,
  receiptContradictsPlanOptions,
  registrationPlanOptionsValidator,
  samePlanOptions,
} from "./register-options.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const ORGANIZATION_ID = id(1);
const PLAN = { id: id(12), name: "Mensuel", price: "300.00", durationMonths: 1 };
const receipt = (overrides = {}) => ({
  amountMinor: "30000",
  plan: { id: PLAN.id, name: "Mensuel", durationMonths: 1 },
  ...overrides,
});
const apiPlan = (overrides = {}) => ({
  id: PLAN.id,
  organizationId: ORGANIZATION_ID,
  name: PLAN.name,
  price: PLAN.price,
  currency: "MAD",
  durationMonths: 1,
  isActive: true,
  ...overrides,
});
const page = (items) => ({ items, limit: 100, offset: 0, hasMore: false });

test("retained plan options are fresh for five minutes and keyed without personal input", () => {
  assert.equal(PLAN_OPTIONS_FRESH_MS, 300_000);
  assert.deepEqual(PLAN_OPTIONS_FILTERS, { isActive: true, limit: 100 });
});

test("a receipt matching the retained plan keeps the options", () => {
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt()), false);
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt({ plan: { id: PLAN.id.toUpperCase(), name: "Mensuel", durationMonths: 1 } })), false);
  const free = { ...PLAN, price: "0.00" };
  assert.equal(receiptContradictsPlanOptions([free], receipt({ amountMinor: "0" })), false);
});

test("a simulated stale price, duration, name or removed plan discards the retained options", () => {
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt({ amountMinor: "35000" })), true, "the server charged a new price");
  assert.equal(receiptContradictsPlanOptions([{ ...PLAN, price: "350.00" }], receipt()), true, "the form showed a higher price");
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt({ plan: { id: PLAN.id, name: "Mensuel", durationMonths: 3 } })), true);
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt({ plan: { id: PLAN.id, name: "Renamed", durationMonths: 1 } })), true);
  assert.equal(receiptContradictsPlanOptions([], receipt()), true, "a plan missing from the options");
  assert.equal(receiptContradictsPlanOptions([{ ...PLAN, price: "300" }], receipt()), true, "an unreadable price never counts as verified");
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt({ amountMinor: "300,00" })), true);
});

test("the plan option guard accepts only the compact option shape", () => {
  assert.equal(isRegistrationPlanOptions([PLAN]), true);
  assert.equal(isRegistrationPlanOptions([]), true);
  for (const value of [null, {}, [{ id: 1 }], [{ ...PLAN, durationMonths: "1" }], [{ ...PLAN, price: undefined }], "options"]) {
    assert.equal(isRegistrationPlanOptions(value), false);
  }
});

test("refreshed options must be active plans of the requested organization and bounded", () => {
  const validate = registrationPlanOptionsValidator(ORGANIZATION_ID.toUpperCase());
  assert.deepEqual(validate(page([apiPlan()])), [PLAN]);
  assert.deepEqual(validate(page([])), []);
  assert.throws(() => validate(page([apiPlan({ isActive: false })])), /Invalid registration plan options/);
  assert.throws(() => validate(page([apiPlan({ organizationId: id(2) })])), /Invalid registration plan options/);
  assert.throws(() => validate({ ...page([apiPlan()]), limit: 25 }));
  assert.throws(() => validate({ ...page([apiPlan()]), offset: 100 }));
  assert.throws(() => validate(null));
});

test("an equivalent server snapshot keeps the retained options and any change replaces them", () => {
  const other = { id: id(13), name: "Trimestriel", price: "800.00", durationMonths: 3 };
  assert.equal(samePlanOptions([PLAN, other], [{ ...PLAN, id: PLAN.id.toUpperCase() }, { ...other }]), true);
  for (const changed of [
    [PLAN],
    [other, PLAN],
    [{ ...PLAN, price: "310.00" }, other],
    [{ ...PLAN, name: "Mensuel+" }, other],
    [{ ...PLAN, durationMonths: 2 }, other],
  ]) {
    assert.equal(samePlanOptions([PLAN, other], changed), false);
  }
});

test("the detail of a plan is kept, checked and replaced when its version changes", () => {
  const quote = { version: "a".repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "30000" }], totalMinor: "30000" };
  const [option] = registrationPlanOptionsValidator(ORGANIZATION_ID)(page([apiPlan({ quote })]));
  assert.deepEqual(option, { ...PLAN, quote });
  assert.equal(isRegistrationPlanOptions([option]), true);
  assert.equal(isRegistrationPlanOptions([{ ...option, quote: { ...quote, version: "short" } }]), false);
  assert.equal(samePlanOptions([option], [{ ...option }]), true);
  assert.equal(samePlanOptions([option], [{ ...option, quote: { ...quote, version: "b".repeat(64) } }]), false);
});

test("a price changed for one member does not say that the plan changed", () => {
  const changed = { amountMinor: "25000", priceChange: { originalMinor: "30000", finalMinor: "25000" } };
  assert.equal(receiptContradictsPlanOptions([PLAN], receipt(changed)), false);
  assert.equal(receiptContradictsPlanOptions([{ ...PLAN, price: "250.00" }], receipt(changed)), true);
});

test("the offers of a plan are kept, checked and replaced when one changes", () => {
  const offer = { id: id(40), name: "Rentrée", endsOn: null, priceMinor: "25000",
    quote: { version: "a".repeat(64), lines: [{ kind: "membership", label: "Mensuel", quantity: 1, amountMinor: "25000" }], totalMinor: "25000" } };
  const [option] = registrationPlanOptionsValidator(ORGANIZATION_ID)(page([apiPlan({ offers: [offer] })]));
  assert.deepEqual(option, { ...PLAN, offers: [offer] });
  assert.equal(isRegistrationPlanOptions([option]), true);
  assert.equal(isRegistrationPlanOptions([{ ...option, offers: [{ ...offer, id: "x" }] }]), false);
  assert.equal(samePlanOptions([option], [{ ...option }]), true);
  assert.equal(samePlanOptions([option], [{ ...option, offers: [] }]), false);
});
