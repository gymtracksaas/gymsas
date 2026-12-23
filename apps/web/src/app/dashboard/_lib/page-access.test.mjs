import assert from "node:assert/strict";
import test from "node:test";

import {
  WORKSPACE_PAGE_KEYS,
  allowedWorkspacePages,
  canOpenWorkspacePage,
  canReadMembers,
  canReadMemberships,
  canReadPlans,
  canViewDeadlines,
  dashboardReturnHref,
  pageAccessDeniedMessage,
} from "./page-access.ts";
import { dashboardNavigation } from "../_components/dashboard-navigation-model.ts";

const ORG_ID = "00000000-0000-4000-8000-000000000001";

function org(overrides = {}) {
  return {
    id: ORG_ID,
    name: "Atlas Gym",
    role: "owner",
    status: "active",
    sites: [{ id: "00000000-0000-4000-8000-000000000002", name: "Main", timezone: "Africa/Casablanca" }],
    cashPinRequired: false,
    hasCashPin: true,
    ...overrides,
  };
}

function custom(permissions, status = "active") {
  return org({
    role: "custom",
    status,
    customRole: { id: "00000000-0000-4000-8000-000000000099", name: "Accounts", permissions },
  });
}

test("Owner, legacy manager, and Caissier-equivalent custom role keep today's permitted pages", () => {
  assert.deepEqual(allowedWorkspacePages(org({ role: "owner" })), WORKSPACE_PAGE_KEYS);
  assert.deepEqual(allowedWorkspacePages(org({ role: "owner", status: "suspended" })), WORKSPACE_PAGE_KEYS);
  assert.deepEqual(allowedWorkspacePages(org({ role: "manager" })), [
    "dashboard",
    "members",
    "memberships",
    "plans",
    "deadlines",
  ]);
  assert.deepEqual(allowedWorkspacePages(org({ role: "manager", status: "suspended" })), [
    "dashboard",
    "members",
    "memberships",
    "plans",
  ]);
  const caissier = custom(["members.read", "memberships.read", "plans.read", "periods.read", "payments.collect"]);
  assert.deepEqual(allowedWorkspacePages(caissier), [
    "dashboard",
    "members",
    "memberships",
    "plans",
    "deadlines",
  ]);
});

test("Limited custom roles see only pages backed by their permissions", () => {
  assert.deepEqual(allowedWorkspacePages(custom([])), ["dashboard"]);
  assert.deepEqual(allowedWorkspacePages(custom(["payments.summary.read"])), ["dashboard"]);
  assert.deepEqual(allowedWorkspacePages(custom(["members.read"])), ["dashboard", "members"]);
  assert.deepEqual(allowedWorkspacePages(custom(["memberships.read"])), ["dashboard", "memberships"]);
  assert.deepEqual(allowedWorkspacePages(custom(["plans.read"])), ["dashboard", "plans"]);
  assert.deepEqual(allowedWorkspacePages(custom(["members.read", "plans.read"])), [
    "dashboard",
    "members",
    "plans",
  ]);
  assert.deepEqual(allowedWorkspacePages(custom(["members.read", "memberships.read"])), [
    "dashboard",
    "members",
    "memberships",
    "deadlines",
  ]);
  assert.deepEqual(allowedWorkspacePages(custom(["members.read", "memberships.read"], "suspended")), [
    "dashboard",
    "members",
    "memberships",
  ]);
});

test("page predicates match canOpenWorkspacePage for every permission combination", () => {
  const cases = [
    org({ role: "owner" }),
    org({ role: "manager" }),
    org({ role: "manager", status: "suspended" }),
    custom([]),
    custom(["payments.summary.read"]),
    custom(["members.read"]),
    custom(["memberships.read"]),
    custom(["plans.read"]),
    custom(["members.read", "plans.read"]),
    custom(["members.read", "memberships.read"]),
    custom(["members.read", "memberships.read", "plans.read"]),
    custom(["members.read", "memberships.read", "plans.read"], "suspended"),
  ];
  for (const organization of cases) {
    assert.equal(canOpenWorkspacePage(organization, "members"), canReadMembers(organization));
    assert.equal(canOpenWorkspacePage(organization, "memberships"), canReadMemberships(organization));
    assert.equal(canOpenWorkspacePage(organization, "plans"), canReadPlans(organization));
    assert.equal(canOpenWorkspacePage(organization, "deadlines"), canViewDeadlines(organization));
  }
});

test("pageAccessDeniedMessage names the missing access and never blames org membership or ownership falsely", () => {
  assert.equal(pageAccessDeniedMessage("members", custom([])), "Your role does not include access to Members.");
  assert.equal(pageAccessDeniedMessage("memberships", custom([])), "Your role does not include access to Memberships.");
  assert.equal(pageAccessDeniedMessage("plans", custom([])), "Your role does not include permission to view membership plans.");
  assert.equal(pageAccessDeniedMessage("deadlines", custom(["members.read"])), "Your role does not include access to Échéances.");
  assert.equal(
    pageAccessDeniedMessage("deadlines", custom(["members.read", "memberships.read"], "suspended")),
    "Échéances is unavailable while this organization is inactive.",
  );
  assert.equal(pageAccessDeniedMessage("payments", custom([])), "Your role does not include access to Caisse.");
});

test("dashboardReturnHref preserves a valid selected organization and falls back cleanly", () => {
  assert.equal(
    dashboardReturnHref(ORG_ID.toUpperCase()),
    `/dashboard?organization=${ORG_ID}`,
  );
  assert.equal(dashboardReturnHref(undefined), "/dashboard");
  assert.equal(dashboardReturnHref("not-a-uuid"), "/dashboard");
});
