import test from "node:test";
import assert from "node:assert/strict";

import {
  claimDashboardHistoryRefresh,
  dashboardHistoryRouteKey,
  markDashboardDataChanged,
  resetDashboardDataChanges,
} from "./route-freshness.ts";

test("history restore refreshes each filtered route once per organization and session", () => {
  resetDashboardDataChanges();
  const base = { pathname: "/dashboard/members", search: "?organization=org-a", sessionRevision: "rev-1", organizationId: "org-a" };
  const filtered = { pathname: "/dashboard/members", search: "?organization=org-a&status=active", sessionRevision: "rev-1", organizationId: "org-a" };
  const bySite = { pathname: "/dashboard/members", search: "?organization=org-a&siteId=site-1", sessionRevision: "rev-1", organizationId: "org-a" };
  const otherOrg = { pathname: "/dashboard/members", search: "?organization=org-b", sessionRevision: "rev-1", organizationId: "org-b" };

  assert.equal(claimDashboardHistoryRefresh(base), false, "no write, no refresh");

  markDashboardDataChanged({ sessionRevision: "rev-1", organizationId: "ORG-A" });
  assert.equal(claimDashboardHistoryRefresh(base), true);
  assert.equal(claimDashboardHistoryRefresh(base), false, "already refreshed since the write");
  assert.equal(claimDashboardHistoryRefresh(filtered), true, "filtered list refreshes independently");
  assert.equal(claimDashboardHistoryRefresh(bySite), true, "site-filtered list refreshes independently");
  assert.equal(claimDashboardHistoryRefresh(otherOrg), false, "other organization is unaffected by org-a write");

  markDashboardDataChanged({ sessionRevision: "rev-1", organizationId: "org-a" });
  assert.equal(claimDashboardHistoryRefresh(base), true, "a later write refreshes it again");
  assert.equal(claimDashboardHistoryRefresh(filtered), true, "a later write refreshes filtered views again");

  assert.equal(
    claimDashboardHistoryRefresh({ ...base, sessionRevision: "rev-2" }),
    false,
    "session change clears previous session mutations",
  );
  assert.equal(claimDashboardHistoryRefresh(base), false, "previous session mutation stays cleared");

  resetDashboardDataChanges();
});

test("sensitive search params are hashed instead of stored raw while still distinguishing distinct queries", () => {
  const first = dashboardHistoryRouteKey({
    pathname: "/dashboard/members",
    search: "?q=Alice+Benali&page=1",
    organizationId: "org-a",
    sessionRevision: "rev-1",
  });
  const second = dashboardHistoryRouteKey({
    pathname: "/dashboard/members",
    search: "?q=Karim+Tazi&page=1",
    organizationId: "org-a",
    sessionRevision: "rev-1",
  });
  assert.equal(first.key.includes("Alice"), false);
  assert.equal(second.key.includes("Karim"), false);
  assert.notEqual(first.key, second.key);
});
