import test from "node:test";
import assert from "node:assert/strict";

import { canCollectCash, canReadCashReceipts, canReadCashSummary, canRegisterAndCollect, canRenewWithCollect, canReverseCash, canViewDeadlines, canViewOverduePayments, cashSetupNeeded, deadlinePage, membershipPeriodsPage, PLAN_UNKNOWN_LABEL } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;

const organization = (overrides = {}) => ({
  id: id(1),
  name: "Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: true,
  ...overrides,
});

const custom = (permissions, overrides = {}) => organization({
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
  ...overrides,
});

test("legacy owner and manager staff keep full cash capabilities while active", () => {
  for (const role of ["owner", "manager"]) {
    const org = organization({ role });
    assert.equal(canCollectCash(org), true);
    assert.equal(canReadCashReceipts(org), true);
    assert.equal(canRenewWithCollect(org), true);
    assert.equal(canRegisterAndCollect(org), true);
  }
});

test("overdue payments need the billing periods on top of the deadline lists", () => {
  for (const role of ["owner", "manager"]) assert.equal(canViewOverduePayments(organization({ role })), true);
  assert.equal(canViewOverduePayments(custom(["members.read", "memberships.read", "periods.read"])), true);
  for (const missing of ["members.read", "memberships.read", "periods.read"]) {
    const permissions = ["members.read", "memberships.read", "periods.read"].filter((permission) => permission !== missing);
    assert.equal(canViewOverduePayments(custom(permissions)), false, `${missing} missing`);
  }
});

test("a custom role needs payments.collect and its read co-grants to collect", () => {
  assert.equal(canCollectCash(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), true);
  assert.equal(canCollectCash(custom(["payments.collect", "periods.read", "memberships.read"])), false, "members.read missing");
  assert.equal(canCollectCash(custom(["periods.read", "memberships.read", "members.read"])), false, "collect action missing");
});

test("a custom role needs the renewal grants to renew and collect", () => {
  const grants = ["memberships.create", "periods.generate", "memberships.read", "plans.read", "payments.collect", "members.read", "periods.read"];
  assert.equal(canRenewWithCollect(custom(grants)), true);
  assert.equal(canRenewWithCollect(custom(grants.slice(1))), false, "one missing grant denies the whole flow");
});

test("a custom role needs the register grants and a site to register and collect", () => {
  const grants = ["members.create", "members.read", "plans.read", "memberships.create", "memberships.read", "periods.generate", "periods.read", "payments.collect"];
  assert.equal(canRegisterAndCollect(custom(grants)), true);
  assert.equal(canRegisterAndCollect(custom(grants.slice(2))), false, "one missing grant denies the flow");
  assert.equal(canRegisterAndCollect(custom(grants, { sites: [] })), false, "no assigned site offers no screen");
});

test("a suspended organization is read-only for every cash action", () => {
  for (const status of ["suspended", "provisioning"]) {
    const org = organization({ status });
    assert.equal(canCollectCash(org), false);
    assert.equal(canReadCashReceipts(org), false);
    assert.equal(canRenewWithCollect(org), false);
    assert.equal(canRegisterAndCollect(org), false);
    assert.equal(canCollectCash(custom(["payments.collect"], { status })), false);
  }
});

test("the cash setup invitation follows the policy, the missing code and the collect grant", () => {
  assert.equal(cashSetupNeeded(organization({ cashPinRequired: true, hasCashPin: false })), true);
  assert.equal(cashSetupNeeded(organization({ cashPinRequired: false, hasCashPin: false })), false, "a disabled rule never prompts");
  assert.equal(cashSetupNeeded(organization({ cashPinRequired: true, hasCashPin: true })), false, "an existing code never prompts");
  assert.equal(cashSetupNeeded(organization({ cashPinRequired: true, hasCashPin: false, status: "suspended" })), false, "an inactive organization never prompts");
  const collector = ["payments.collect", "periods.read", "memberships.read", "members.read"];
  assert.equal(cashSetupNeeded(custom(collector, { cashPinRequired: true, hasCashPin: false })), true);
  assert.equal(cashSetupNeeded(custom(["payments.collect"], { cashPinRequired: true, hasCashPin: false })), false, "a role without the full collect grant never prompts");
});

test("receipt reversal stays owner-only, never manager or custom", () => {
  assert.equal(canReverseCash(organization()), true);
  assert.equal(canReverseCash(organization({ role: "manager" })), false);
  assert.equal(canReverseCash(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), false);
  assert.equal(canReverseCash(organization({ status: "suspended" })), false);
});

test("the revenue summary is visible only to the owner and a granted custom role", () => {
  assert.equal(canReadCashSummary(organization()), true);
  assert.equal(canReadCashSummary(custom(["payments.summary.read", "payments.collect"])), true);
  assert.equal(canReadCashSummary(custom(["payments.collect"])), false, "payments.collect alone never sees totals");
  assert.equal(canReadCashSummary(custom(["members.read", "memberships.read"])), false);
  assert.equal(canReadCashSummary(organization({ role: "manager" })), false, "legacy managers never see totals");
  assert.equal(canReadCashSummary(organization({ status: "suspended" })), true, "a suspended owner keeps read access");
  assert.equal(canReadCashSummary(custom(["payments.summary.read"], { status: "suspended" })), true, "read access is retained where permitted");
});

test("the deadlines list opens to active managers and granted custom roles", () => {
  assert.equal(canViewDeadlines(organization()), true);
  assert.equal(canViewDeadlines(organization({ status: "suspended" })), true, "the owner keeps read access while suspended");
  assert.equal(canViewDeadlines(organization({ role: "manager" })), true);
  assert.equal(canViewDeadlines(organization({ role: "manager", status: "suspended" })), false);
  assert.equal(canViewDeadlines(custom(["memberships.read", "members.read"])), true);
  assert.equal(canViewDeadlines(custom(["memberships.read"])), false, "members.read is a required co-grant");
  assert.equal(canViewDeadlines(custom(["members.read"])), false);
  assert.equal(canViewDeadlines(custom(["payments.collect", "periods.read"]), { status: "suspended" }), false);
});

test("deadline rows carry the member phone for the WhatsApp reminder", () => {
  const page = deadlinePage({
    items: [{
      membershipId: id(70),
      memberId: id(72),
      siteId: id(2),
      amountMinor: null,
      periodId: id(71),
      name: "Amina Idrissi",
      memberNumber: "GT-000123",
      phone: "0612345678",
      site: "Centre",
      plan: "Mensuel",
      date: "2026-11-30",
      paymentState: "unpaid",
    }],
    hasMore: false,
  });
  assert.equal(page.items[0].phone, "0612345678");

  const withoutPhone = deadlinePage({
    items: [{
      membershipId: id(70),
      memberId: id(72),
      siteId: id(2),
      amountMinor: null,
      periodId: null,
      name: "Sans telephone",
      memberNumber: "GT-000124",
      phone: null,
      site: "Centre",
      plan: "Mensuel",
      date: "2026-11-30",
      paymentState: "review",
    }],
    hasMore: false,
  });
  assert.equal(withoutPhone.items[0].phone, null);

  assert.throws(() => deadlinePage({
    items: [{
      membershipId: id(70), memberId: id(72), siteId: id(2), amountMinor: null, periodId: null, name: "X", memberNumber: "GT-000125",
      phone: 42, site: "Centre", plan: "Mensuel", date: "2026-11-30", paymentState: "unpaid",
    }],
    hasMore: false,
  }), "a non-string phone invalidates the payload");
});

test("a row without plans.read keeps its plan empty instead of rejecting the page", () => {
  const page = deadlinePage({
    items: [{
      membershipId: id(70),
      memberId: id(72),
      siteId: id(2),
      amountMinor: null,
      periodId: id(71),
      name: "Sans formule",
      memberNumber: "GT-000126",
      phone: null,
      site: "Centre",
      plan: null,
      date: "2026-11-30",
      paymentState: "unpaid",
    }],
    hasMore: false,
  });
  assert.equal(page.items[0].plan, null);
  assert.equal(page.items[0].plan ?? PLAN_UNKNOWN_LABEL, "Formule inconnue", "the row renders an explicit fallback");

  assert.throws(() => deadlinePage({
    items: [{
      membershipId: id(70), memberId: id(72), siteId: id(2), amountMinor: null, periodId: null, name: "X", memberNumber: "GT-000127",
      phone: null, site: "Centre", plan: 7, date: "2026-11-30", paymentState: "unpaid",
    }],
    hasMore: false,
  }), "a non-string plan is still invalid");
});

test("membership period page keeps the membership's collectable periods and drops cancelled ones", () => {
  const read = membershipPeriodsPage(id(5));
  const period = (n, state, membershipId = id(5)) => ({ id: id(n), membershipId, dueDate: "2026-12-14", state, priceMinor: "25000" });
  assert.deepEqual(read({ items: [period(6, "unpaid"), period(7, "cancelled"), period(8, "overdue")], hasMore: false }), [
    { id: id(6), dueDate: "2026-12-14", paymentState: "unpaid" },
    { id: id(8), dueDate: "2026-12-14", paymentState: "overdue" },
  ]);
  assert.throws(() => read({ items: [period(9, "unpaid", id(10))] }), "a period of another membership is rejected");
  assert.throws(() => read({ items: [period(9, "review")] }), "an unknown period state is rejected");
});

test("deadline rows need the member, the site and an exact amount still owed", () => {
  const row = {
    membershipId: id(70), memberId: id(72), siteId: id(2), periodId: id(71), name: "Amina Idrissi", memberNumber: "GT-000123",
    phone: null, site: "Centre", plan: null, date: "2026-11-30", amountMinor: "20000", paymentState: "unpaid",
  };
  assert.deepEqual(deadlinePage({ items: [row], hasMore: false }).items, [row]);
  for (const wrong of [{ memberId: undefined }, { memberId: "x" }, { siteId: null }, { amountMinor: undefined }, { amountMinor: 20000 }, { amountMinor: "200.00" }, { amountMinor: "-1" }]) {
    assert.throws(() => deadlinePage({ items: [{ ...row, ...wrong }], hasMore: false }), JSON.stringify(wrong));
  }
});
