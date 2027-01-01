import assert from "node:assert/strict";
import test from "node:test";

import {
  WORKSPACE_PAGE_KEYS,
  allowedWorkspacePages,
  canOpenWorkspacePage,
  canReadMembers,
  canReadMemberships,
  canReadPlans,
  canViewClosures,
  canViewDeadlines,
  dashboardReturnHref,
  pageAccessDeniedMessage,
  pageRefusalMessage,
} from "./page-access.ts";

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
  assert.deepEqual(allowedWorkspacePages(org({ role: "owner", status: "suspended" })), WORKSPACE_PAGE_KEYS.filter(page => page !== "cash-sessions"));
  assert.deepEqual(allowedWorkspacePages(org({ role: "manager" })), [
    "dashboard",
    "members",
    "memberships",
    "plans",
    "deadlines",
    "receipts",
    "cash-sessions",
    "schedule",
  ]);
  assert.deepEqual(allowedWorkspacePages(org({ role: "manager", status: "suspended" })), [
    "dashboard",
    "members",
    "memberships",
    "plans",
    "receipts",
  ]);
  const caissier = custom(["members.read", "memberships.read", "plans.read", "periods.read", "payments.collect", "receipts.find"]);
  assert.deepEqual(allowedWorkspacePages(caissier), [
    "dashboard",
    "members",
    "memberships",
    "plans",
    "deadlines",
    "receipts",
    "cash-sessions",
  ]);
});

test("Limited custom roles see only pages backed by their permissions", () => {
  assert.deepEqual(allowedWorkspacePages(custom([])), ["dashboard"]);
  assert.deepEqual(allowedWorkspacePages(custom(["receipts.find"])), ["dashboard", "receipts"]);
  assert.deepEqual(allowedWorkspacePages(custom(["payments.read","periods.read"])), ["dashboard", "receipts"]);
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
  assert.deepEqual(allowedWorkspacePages(custom(["closures.manage"])), ["dashboard", "closures"]);
  assert.deepEqual(allowedWorkspacePages(custom(["closures.manage"], "suspended")), ["dashboard"]);
  assert.deepEqual(allowedWorkspacePages(org({ role: "manager" })).includes("closures"), false);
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
    assert.equal(canOpenWorkspacePage(organization, "closures"), canViewClosures(organization));
  }
});

test("only the owner opens Messages WhatsApp", () => {
  assert.equal(canOpenWorkspacePage(org(), "messages"), true);
  assert.equal(canOpenWorkspacePage(org({ role: "manager" }), "messages"), false);
  assert.equal(canOpenWorkspacePage(custom(["members.read", "memberships.read"]), "messages"), false);
  assert.equal(pageAccessDeniedMessage("messages", custom([])), "Votre rôle ne donne pas accès à la page Messages WhatsApp.");
});

test("only the owner opens Promotions, also while the gym is suspended", () => {
  assert.equal(canOpenWorkspacePage(org(), "promotions"), true);
  assert.equal(canOpenWorkspacePage(org({ status: "suspended" }), "promotions"), true);
  assert.equal(canOpenWorkspacePage(org({ role: "manager" }), "promotions"), false);
  assert.equal(canOpenWorkspacePage(custom(["plans.read", "payments.collect"]), "promotions"), false);
  assert.equal(pageAccessDeniedMessage("promotions", custom([])), "Votre rôle ne donne pas accès à la page Promotions.");
});

test("only the owner opens Historique, also while the gym is suspended", () => {
  assert.equal(canOpenWorkspacePage(org(), "history"), true);
  assert.equal(canOpenWorkspacePage(org({ status: "suspended" }), "history"), true);
  assert.equal(canOpenWorkspacePage(org({ role: "manager" }), "history"), false);
  assert.equal(canOpenWorkspacePage(custom(["members.read", "payments.read"]), "history"), false);
});

test("only the owner opens Rapport mensuel, also while the gym is suspended", () => {
  assert.equal(canOpenWorkspacePage(org(), "report"), true);
  assert.equal(canOpenWorkspacePage(org({ status: "suspended" }), "report"), true);
  assert.equal(canOpenWorkspacePage(org({ role: "manager" }), "report"), false);
  assert.equal(canOpenWorkspacePage(custom(["payments.read", "payments.summary.read"]), "report"), false);
});

test("pageAccessDeniedMessage names the missing access and never blames org membership or ownership falsely", () => {
  assert.equal(pageAccessDeniedMessage("members", custom([])), "Votre rôle ne donne pas accès à la page Membres.");
  assert.equal(pageAccessDeniedMessage("memberships", custom([])), "Votre rôle ne donne pas accès à la page Abonnements.");
  assert.equal(pageAccessDeniedMessage("plans", custom([])), "Votre rôle ne permet pas de voir les formules.");
  assert.equal(pageAccessDeniedMessage("deadlines", custom(["members.read"])), "Votre rôle ne donne pas accès à la page Échéances.");
  assert.equal(
    pageAccessDeniedMessage("deadlines", custom(["members.read", "memberships.read"], "suspended")),
    "Les échéances sont indisponibles tant que cette salle n’est pas active.",
  );
  assert.equal(pageAccessDeniedMessage("payments", custom([])), "Votre rôle ne donne pas accès à la page Caisse.");
  assert.equal(pageAccessDeniedMessage("history", custom([])), "Votre rôle ne donne pas accès à la page Historique.");
});

test("dashboardReturnHref preserves a valid selected organization and falls back cleanly", () => {
  assert.equal(
    dashboardReturnHref(ORG_ID.toUpperCase()),
    `/dashboard?organization=${ORG_ID}`,
  );
  assert.equal(dashboardReturnHref(undefined), "/dashboard");
  assert.equal(dashboardReturnHref("not-a-uuid"), "/dashboard");
});

test("a backend 403 on a page the role can open names site, view or changed access instead of a missing role grant", () => {
  const memberReader = custom(["members.read"]);
  assert.equal(canReadMembers(memberReader), true);
  assert.equal(pageRefusalMessage("members", memberReader), "Vous n’avez pas accès à cette salle ou à ce site.");
  assert.equal(pageRefusalMessage("members", org({ role: "manager" })), "Vous n’avez pas accès à cette salle ou à ce site.");

  const deadlineReader = custom(["members.read", "memberships.read"]);
  assert.equal(canViewDeadlines(deadlineReader), true);
  assert.equal(pageRefusalMessage("deadlines", deadlineReader), "Vous n’avez pas accès à cette vue des échéances ou à ce site.");
  assert.equal(pageRefusalMessage("deadlines", org({ role: "manager" })), "Vous n’avez pas accès à cette vue des échéances ou à ce site.");
});

test("a refusal on a page the role cannot open still names the missing role access", () => {
  const accounts = custom(["payments.summary.read"]);
  assert.equal(pageRefusalMessage("members", accounts), "Votre rôle ne donne pas accès à la page Membres.");
  assert.equal(pageRefusalMessage("deadlines", accounts), "Votre rôle ne donne pas accès à la page Échéances.");
  assert.equal(pageRefusalMessage("deadlines", custom(["members.read"])), "Votre rôle ne donne pas accès à la page Échéances.");
  assert.equal(
    pageRefusalMessage("deadlines", custom(["members.read", "memberships.read"], "suspended")),
    "Les échéances sont indisponibles tant que cette salle n’est pas active.",
  );
});
