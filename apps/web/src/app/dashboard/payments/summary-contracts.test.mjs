import test from "node:test";
import assert from "node:assert/strict";

import { cashSummary, collectorBreakdownRows } from "./summary-contracts.ts";

const bucket = (overrides = {}) => ({
  count: 2,
  netAmountMinor: "30000",
  reversedCount: 1,
  reversedAmountMinor: "15000",
  ...overrides,
});

const zero = () => bucket({ count: 0, netAmountMinor: "0", reversedCount: 0, reversedAmountMinor: "0" });

const summary = (overrides = {}) => ({
  currency: "MAD",
  today: bucket(),
  week: bucket({ netAmountMinor: "120000" }),
  month: bucket({ netAmountMinor: "450000" }),
  sites: [{
    siteId: "00000000-0000-4000-8000-000000000002",
    siteName: "Centre",
    today: bucket(),
    week: bucket(),
    month: bucket(),
  }],
  collectors: [{
    kind: "staff",
    collectorId: "00000000-0000-4000-8000-000000000003",
    displayName: "Nadia Cashier",
    email: "staff@example.test",
    role: null,
    deactivated: false,
    today: bucket(),
    week: bucket(),
    month: bucket(),
  }],
  assistants: [{
    authUserId: "00000000-0000-4000-8000-000000000003",
    email: "staff@example.test",
    today: bucket(),
    week: bucket(),
    month: bucket(),
  }],
  ...overrides,
});

test("the summary validator reads the exact API shape with collectors", () => {
  const parsed = cashSummary(summary());
  assert.equal(parsed.currency === undefined, true, "currency is a gate, not an echoed field");
  assert.equal(parsed.today.netAmountMinor, "30000");
  assert.equal(parsed.sites[0].siteName, "Centre");
  assert.equal(parsed.collectors?.length, 1);
  assert.equal(parsed.collectors?.[0].kind, "staff");
  assert.equal(parsed.assistants[0].email, "staff@example.test");
  assert.equal(parsed.week.count, 2);
});

test("a day with more cancelled than received keeps its minus, and an unreadable minus is refused", () => {
  const minus = (signedNetAmountMinor) => summary({ today: bucket({ count: 0, netAmountMinor: "0", signedNetAmountMinor }) });
  const { today } = cashSummary(minus("-35000"));
  assert.deepEqual(today, { count: 0, netAmountMinor: "-35000", reversedCount: 1, reversedAmountMinor: "15000" });
  for (const value of ["35000", "-0", "-", "-3.5", -35000, null]) assert.throws(() => cashSummary(minus(value)));
});

test("the summary validator stays backward-compatible with an older API without collectors", () => {
  const legacy = summary();
  delete legacy.collectors;
  const parsed = cashSummary(legacy);
  assert.equal(parsed.collectors, null);
  const rows = collectorBreakdownRows(parsed);
  assert.deepEqual(rows.map((r) => ({ key: r.key, label: r.label })), [
    { key: "00000000-0000-4000-8000-000000000003", label: "staff@example.test" },
  ]);
});

test("collectorBreakdownRows formats owner labels, deactivated staff, unknown collectors, and duplicate labels", () => {
  const parsed = cashSummary(summary({
    collectors: [
      {
        kind: "staff",
        collectorId: "00000000-0000-4000-8000-000000000011",
        displayName: "Yassine",
        email: "yassine.a@example.test",
        role: null,
        deactivated: false,
        today: bucket({ netAmountMinor: "60000" }),
        week: bucket(),
        month: bucket(),
      },
      {
        kind: "staff",
        collectorId: "00000000-0000-4000-8000-000000000012",
        displayName: "Yassine",
        email: "yassine.b@example.test",
        role: null,
        deactivated: false,
        today: bucket({ netAmountMinor: "60000" }),
        week: bucket(),
        month: bucket(),
      },
      {
        kind: "staff",
        collectorId: "00000000-0000-4000-8000-000000000013",
        displayName: null,
        email: "cashier@example.test",
        role: null,
        deactivated: false,
        today: bucket(),
        week: bucket(),
        month: bucket(),
      },
      {
        kind: "staff",
        collectorId: "00000000-0000-4000-8000-000000000014",
        displayName: null,
        email: null,
        role: "owner",
        deactivated: false,
        today: bucket(),
        week: bucket(),
        month: bucket(),
      },
      {
        kind: "staff",
        collectorId: "00000000-0000-4000-8000-000000000015",
        displayName: "Former Staff",
        email: "former@example.test",
        role: "manager",
        deactivated: true,
        today: bucket(),
        week: bucket(),
        month: bucket(),
      },
      {
        kind: "unknown",
        collectorId: "00000000-0000-4000-8000-000000000016",
        today: bucket(),
        week: bucket(),
        month: bucket(),
      },
    ],
  }));

  const rows = collectorBreakdownRows(parsed);
  assert.deepEqual(
    rows.map((r) => ({ key: r.key, label: r.label })),
    [
      { key: "00000000-0000-4000-8000-000000000011", label: "Yassine (yassine.a@example.test)" },
      { key: "00000000-0000-4000-8000-000000000012", label: "Yassine (yassine.b@example.test)" },
      { key: "00000000-0000-4000-8000-000000000013", label: "cashier@example.test" },
      { key: "00000000-0000-4000-8000-000000000014", label: "Propriétaire" },
      { key: "00000000-0000-4000-8000-000000000015", label: "Former Staff (compte désactivé)" },
      { key: "00000000-0000-4000-8000-000000000016", label: "Encaisseur inconnu" },
    ],
  );
});

test("collectorBreakdownRows renders the viewer, the other collectors and the total for staff viewers", () => {
  const parsed = cashSummary(summary({
    today: bucket({ count: 3, netAmountMinor: "280000" }),
    week: bucket({ count: 3, netAmountMinor: "280000" }),
    month: bucket({ count: 3, netAmountMinor: "280000" }),
    assistants: [],
    collectors: [
      { kind: "viewer", today: bucket({ count: 1, netAmountMinor: "120000" }), week: bucket({ count: 1, netAmountMinor: "120000" }), month: bucket({ count: 1, netAmountMinor: "120000" }) },
      { kind: "others", today: bucket({ count: 2, netAmountMinor: "160000" }), week: bucket({ count: 2, netAmountMinor: "160000" }), month: bucket({ count: 2, netAmountMinor: "160000" }) },
    ],
  }));

  const rows = collectorBreakdownRows(parsed);
  assert.deepEqual(
    rows.map((r) => ({ key: r.key, label: r.label, today: r.today.netAmountMinor, emphasized: Boolean(r.emphasized) })),
    [
      { key: "viewer", label: "Vous", today: "120000", emphasized: false },
      { key: "others", label: "Autres encaisseurs", today: "160000", emphasized: false },
      { key: "total", label: "Total", today: "280000", emphasized: true },
    ],
  );

  const zeroViewer = cashSummary(summary({
    today: bucket({ count: 1, netAmountMinor: "100000" }),
    assistants: [],
    collectors: [
      { kind: "viewer", today: zero(), week: zero(), month: zero() },
      { kind: "others", today: bucket({ count: 1, netAmountMinor: "100000" }), week: bucket(), month: bucket() },
    ],
  }));
  assert.equal(collectorBreakdownRows(zeroViewer)[0].today.netAmountMinor, "0");
});

test("a malformed summary is rejected instead of showing invented totals", () => {
  for (const broken of [
    null,
    "summary",
    summary({ currency: "EUR" }),
    summary({ today: { count: 1, netAmountMinor: "30000" } }),
    summary({ today: bucket({ netAmountMinor: "-30000" }) }),
    summary({ today: bucket({ netAmountMinor: "12.50" }) }),
    summary({ today: bucket({ count: 1.5 }) }),
    summary({ sites: [{ siteId: "not-a-uuid", siteName: "X", today: bucket(), week: bucket(), month: bucket() }] }),
    summary({ assistants: [{ authUserId: "00000000-0000-4000-8000-000000000003" }] }),
    summary({ collectors: [{ kind: "invalid", today: bucket(), week: bucket(), month: bucket() }] }),
    summary({ collectors: [{ kind: "staff", collectorId: "not-a-uuid", displayName: null, email: null, role: null, deactivated: false, today: bucket(), week: bucket(), month: bucket() }] }),
    summary({ collectors: "none" }),
    summary({ sites: "all" }),
  ]) {
    assert.throws(() => cashSummary(broken));
  }
});
