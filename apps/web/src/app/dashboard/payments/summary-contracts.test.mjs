import test from "node:test";
import assert from "node:assert/strict";

import { cashSummary } from "./summary-contracts.ts";

const bucket = (overrides = {}) => ({
  count: 2,
  netAmountMinor: "30000",
  reversedCount: 1,
  reversedAmountMinor: "15000",
  ...overrides,
});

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
  assistants: [{
    authUserId: "00000000-0000-4000-8000-000000000003",
    email: "staff@example.test",
    today: bucket(),
    week: bucket(),
    month: bucket(),
  }],
  ...overrides,
});

test("the summary validator reads the exact API shape", () => {
  const parsed = cashSummary(summary());
  assert.equal(parsed.currency === undefined, true, "currency is a gate, not an echoed field");
  assert.equal(parsed.today.netAmountMinor, "30000");
  assert.equal(parsed.sites[0].siteName, "Centre");
  assert.equal(parsed.assistants[0].email, "staff@example.test");
  assert.equal(parsed.week.count, 2);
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
    summary({ sites: "all" }),
  ]) {
    assert.throws(() => cashSummary(broken));
  }
});
