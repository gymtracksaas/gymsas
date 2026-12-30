import test from "node:test";
import assert from "node:assert/strict";

import { canChangePrice, canCollectCash, canCorrectImportedCoverage, canReadCashReceipts, canReadCashSummary, canReadPayments, canReadPeriods, canRegisterWithoutCollect, canRenewWithCollect, canReverseCash, canViewDeadlines, canViewOverduePayments, cashSetupNeeded, deadlineList, deadlinePage, deadlinePaymentLabel, IMPORTED_COVERAGE_LABEL, memberPeriodsPage, membershipPeriodsPage } from "./contracts.ts";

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
    assert.equal(canRegisterWithoutCollect(org), true);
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

test("a custom role needs the register grants and a site to register a membership, without the right to collect", () => {
  const grants = ["members.create", "members.read", "plans.read", "memberships.create", "memberships.read", "periods.generate", "periods.read"];
  assert.equal(canRegisterWithoutCollect(custom(grants)), true);
  assert.equal(canRegisterWithoutCollect(custom(grants.slice(2))), false, "one missing grant denies the flow");
  assert.equal(canRegisterWithoutCollect(custom(grants, { sites: [] })), false, "no assigned site offers no screen");
});

test("a suspended organization is read-only for every cash action", () => {
  for (const status of ["suspended", "provisioning"]) {
    const org = organization({ status });
    assert.equal(canCollectCash(org), false);
    assert.equal(canReadCashReceipts(org), false);
    assert.equal(canRenewWithCollect(org), false);
    assert.equal(canRegisterWithoutCollect(org), false);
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

test("imported coverage keeps its origin label and only the owner corrects it", () => {
  const row = {
    membershipId: id(70), memberId: id(72), siteId: id(2), periodId: null, name: "Amina Idrissi", memberNumber: "GT-000123",
    phone: null, site: "Centre", plan: "Mensuel", date: "2026-11-30", amountMinor: null, paymentState: "review",
  };
  const legacy = deadlinePage({ items: [row], hasMore: false }).items[0];
  assert.equal(legacy.imported, false);
  assert.equal(deadlinePaymentLabel(legacy), "Règlement non enregistré");
  const imported = deadlinePage({ items: [{ ...row, imported: true }], hasMore: false }).items[0];
  assert.equal(imported.imported, true);
  assert.equal(IMPORTED_COVERAGE_LABEL, "Repris de votre ancien fichier");
  assert.equal(deadlinePaymentLabel(imported), "Repris de votre ancien fichier");
  assert.equal(deadlinePaymentLabel({ ...imported, paymentState: "paid" }), "Payé");
  assert.equal(canCorrectImportedCoverage(organization()), true);
  for (const refused of [
    organization({ role: "manager" }), custom(["members.read"]), organization({ status: "suspended" }),
  ]) assert.equal(canCorrectImportedCoverage(refused), false);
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
    membershipId: id(70), memberId: id(72), siteId: id(2), periodId: id(71), name: "Amina Idrissi", memberCode: "124", memberNumber: "GT-000123",
    phone: null, site: "Centre", plan: null, date: "2026-11-30", amountMinor: "20000", paymentState: "unpaid",
  };
  assert.deepEqual(deadlinePage({ items: [{ ...row, firstName: "Amina" }], hasMore: false }).items, [{ ...row, firstName: "Amina", imported: false }]);
  assert.equal(deadlinePage({ items: [row], hasMore: false }).items[0].firstName, null, "an API without first names stays valid");
  for (const wrong of [{ firstName: 7 }, { memberId: undefined }, { memberId: "x" }, { siteId: null }, { amountMinor: undefined }, { amountMinor: 20000 }, { amountMinor: "200.00" }, { amountMinor: "-1" }]) {
    assert.throws(() => deadlinePage({ items: [{ ...row, ...wrong }], hasMore: false }), JSON.stringify(wrong));
  }
});

test("the total of the list is exact, and an API without a total stays valid", () => {
  const read = (total) => deadlineList({ items: [], hasMore: false, ...(total === undefined ? {} : { unpaidTotal: total }) }).total;
  assert.deepEqual(read({ count: 60, amountMinor: "1200000" }), { count: 60, amountMinor: "1200000" });
  assert.equal(read(), null);
  for (const wrong of [null, 60, {}, { count: "60", amountMinor: "1" }, { count: -1, amountMinor: "1" }, { count: 1, amountMinor: 1 }, { count: 1, amountMinor: "1.5" }]) {
    assert.throws(() => read(wrong), JSON.stringify(wrong));
  }
});

test("deadline rows carry the days and the end when the API sends them", () => {
  const row = {
    membershipId: id(70), memberId: id(72), siteId: id(2), periodId: id(71), name: "Amina Idrissi", memberCode: "124", memberNumber: "GT-000123",
    firstName: "Amina", phone: null, site: "Centre", plan: null, date: "2026-11-30", amountMinor: "20000", paymentState: "overdue", imported: false,
  };
  assert.deepEqual(deadlinePage({ items: [{ ...row, daysPast: 3, ended: true }], hasMore: false }).items, [{ ...row, daysPast: 3, ended: true }]);
  for (const wrong of [{ daysPast: "3" }, { daysPast: 1.5 }, { ended: "no" }, { ended: null }]) {
    assert.throws(() => deadlinePage({ items: [{ ...row, ...wrong }], hasMore: false }), JSON.stringify(wrong));
  }
});

test("deadline rows keep the short code, and an API without codes stays valid", () => {
  const previous = {
    membershipId: id(70), memberId: id(72), siteId: id(2), periodId: id(71), name: "Amina Idrissi", memberNumber: "GT-000123",
    phone: null, site: "Centre", plan: null, date: "2026-11-30", amountMinor: "20000", paymentState: "unpaid",
  };
  const read = (row) => deadlinePage({ items: [row], hasMore: false }).items[0];
  assert.equal(read({ ...previous, memberCode: "124" }).memberCode, "124");
  for (const row of [previous, { ...previous, memberCode: null }]) assert.deepEqual(read(row), { ...previous, firstName: null, memberCode: null, imported: false });
  for (const memberCode of ["099", "GT-1", 124, ""]) assert.throws(() => read({ ...previous, memberCode }), JSON.stringify(memberCode));
});

test("each profile section follows its own read right, also in a read-only gym", () => {
  const cashier = ["members.create", "members.read", "memberships.create", "memberships.read", "payments.collect", "periods.generate", "periods.read", "plans.read"];
  for (const [org, periods, payments] of [
    [organization(), true, true], [organization({ role: "manager" }), true, true], [organization({ status: "suspended" }), true, true],
    [custom(cashier), true, false], [custom(["members.read"]), false, false], [custom(["payments.read"]), false, false],
    [custom(["payments.read", "periods.read"]), true, true],
  ]) {
    assert.equal(canReadPeriods(org), periods);
    assert.equal(canReadPayments(org), payments);
  }
});

test("a member period page keeps only the known fields and refuses another member", () => {
  const row = {
    id: id(30), membershipId: id(31), memberId: id(32), siteId: id(2), startsOn: "2026-12-01", endsOnExclusive: "2027-01-01",
    dueDate: "2026-12-05", priceMinor: "30000", state: "unpaid", paymentId: id(33),
  };
  const read = memberPeriodsPage(id(32), 12);
  assert.deepEqual(read({ items: [row, { ...row, state: "cancelled" }], hasMore: true }), { hasMore: true, items: [{
    id: id(30), membershipId: id(31), startsOn: "2026-12-01", endsOnExclusive: "2027-01-01", dueDate: "2026-12-05", amountMinor: "30000", paymentState: "unpaid",
  }] });
  for (const wrong of [
    { memberId: id(40) }, { membershipId: "x" }, { priceMinor: 30000 }, { priceMinor: "300.00" }, { startsOn: "01/12/2026" },
    { endsOnExclusive: null }, { dueDate: undefined }, { state: "review" }, { id: null },
  ]) assert.throws(() => read({ items: [{ ...row, ...wrong }], hasMore: false }), JSON.stringify(wrong));
  assert.throws(() => read({ items: [] }));
  assert.throws(() => read({ items: Array(13).fill(row), hasMore: false }));
});

test("AC1: only the owner, or a role that received the permission, can change a price in an active gym", () => {
  const right = ["payments.price.change"];
  assert.equal(canChangePrice(custom(right)), true);
  assert.equal(canChangePrice(custom(["payments.collect", "periods.read", "memberships.read", "members.read"])), false);
  assert.equal(canChangePrice(custom(right, { status: "suspended" })), false);
  assert.equal(canChangePrice({ ...custom([]), role: "owner", customRole: null }), true);
  assert.equal(canChangePrice({ ...custom([]), role: "manager", customRole: null }), false);
});
