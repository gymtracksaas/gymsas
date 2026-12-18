import test from "node:test";
import assert from "node:assert/strict";

import { claimDashboardHistoryRefresh, markDashboardDataChanged, resetDashboardDataChanges } from "./route-freshness.ts";

test("history restore refreshes each dashboard route once after a confirmed write", () => {
  resetDashboardDataChanges();
  assert.equal(claimDashboardHistoryRefresh("/dashboard/members"), false, "no write, no refresh");

  markDashboardDataChanged();
  assert.equal(claimDashboardHistoryRefresh("/dashboard/members"), true);
  assert.equal(claimDashboardHistoryRefresh("/dashboard/members"), false, "already refreshed since the write");
  assert.equal(claimDashboardHistoryRefresh("/dashboard"), true, "every other restored route refreshes once too");

  markDashboardDataChanged();
  assert.equal(claimDashboardHistoryRefresh("/dashboard/members"), true, "a later write refreshes it again");
  resetDashboardDataChanges();
  assert.equal(claimDashboardHistoryRefresh("/dashboard"), false);
});
