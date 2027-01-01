import test from "node:test";
import assert from "node:assert/strict";

import { activeKeyFor, dashboardNavigation, quickNavigation, matchesWorkspaceSelection, receivedAnnouncementSummary, receivedBefore, sameWorkspaceProjection } from "./dashboard-navigation-model.ts";
import { allowedWorkspacePages, canReadMembers, canReadMemberships, canReadPlans, canViewDeadlines } from "../_lib/page-access.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";

const keysOf = (navigation) =>
  navigation.groups.flatMap((group) => group.items.map((item) => item.key));

test("the owner navigation carries the Caisse ledger entry with the selected organization", () => {
  const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role: "owner", allowedPages: allowedWorkspacePages({ role: "owner", status: "active" }) });
  const dailyGroup = navigation.groups.find((group) => group.id === "daily");
  const payments = dailyGroup?.items.find((item) => item.key === "payments");
  assert.ok(payments, "the Owner sidebar has a Caisse entry");
  assert.equal(payments.label, "Caisse");
  assert.equal(payments.href, `/dashboard/payments?organization=${encodeURIComponent(ORGANIZATION)}`,
    "the entry preserves the verified organization selection");
});

test("Historique is the last administration entry and only the owner has it", () => {
  const navigation = (role) => dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active" }) });
  const administration = navigation("owner").groups.find((group) => group.id === "administration");
  assert.deepEqual(administration?.items.at(-1), {
    key: "history", label: "Historique", href: `/dashboard/history?organization=${ORGANIZATION}`,
  });
  for (const role of ["manager", "custom"]) assert.equal(keysOf(navigation(role)).includes("history"), false, role);
});

test("Rapport mensuel is an administration entry that only the owner has", () => {
  const navigation = (role) => dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active" }) });
  const administration = navigation("owner").groups.find((group) => group.id === "administration");
  assert.deepEqual(administration?.items.find((item) => item.key === "report"), {
    key: "report", label: "Rapport mensuel", href: `/dashboard/report?organization=${ORGANIZATION}`,
  });
  for (const role of ["manager", "custom"]) assert.equal(keysOf(navigation(role)).includes("report"), false, role);
});

test("Messages WhatsApp is an administration entry that only the owner has", () => {
  const navigation = (role) => dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active" }) });
  const administration = navigation("owner").groups.find((group) => group.id === "administration");
  assert.deepEqual(administration?.items.find((item) => item.key === "messages"), {
    key: "messages", label: "Messages WhatsApp", href: `/dashboard/messages?organization=${ORGANIZATION}`,
  });
  for (const role of ["manager", "custom"]) assert.equal(keysOf(navigation(role)).includes("messages"), false, role);
});

test("non-owner roles have no Caisse entry and no administration group", () => {
  for (const role of ["manager", "custom"]) {
    const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active" }) });
    assert.equal(
      keysOf(navigation).includes("payments"),
      false,
      `${role} never sees the ledger entry`,
    );
    assert.equal(
      navigation.groups.some((group) => group.id === "administration"),
      false,
    );
  }
});

test("the deadlines entry stays available to every staff role", () => {
  for (const role of ["owner", "manager", "custom"]) {
    const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active", customRole: { id: "r", name: "Caissier", permissions: ["members.read", "memberships.read"] } }) });
    assert.equal(keysOf(navigation).includes("deadlines"), true, role);
  }
});

test("only an unambiguous organization selection may display the verified sidebar", () => {
  const organizationId = "7c027631-11d2-44fd-b61a-423c85c6064a";
  const projection = { organizationId, organizationCount: 2 };
  const selected = new URLSearchParams({ organization: organizationId.toUpperCase(), q: "first term" });
  assert.equal(matchesWorkspaceSelection(projection, selected), true);
  selected.set("q", "second term");
  assert.equal(matchesWorkspaceSelection(projection, selected), true);
  selected.append("organization", ORGANIZATION);
  assert.equal(matchesWorkspaceSelection(projection, selected), false);
  selected.set("organization", ORGANIZATION);
  assert.equal(matchesWorkspaceSelection(projection, selected), false);
  selected.delete("organization");
  assert.equal(matchesWorkspaceSelection(projection, selected), false);
  assert.equal(matchesWorkspaceSelection({ ...projection, organizationCount: 1 }, selected), true);
});

test("same-organization re-registration can preserve the sidebar without ignoring identity or role changes", () => {
  const projection = {
    organizationId: ORGANIZATION,
    organizationName: "Gym Track",
    role: "owner",
    customRoleName: undefined,
    signedInEmail: "owner@example.test",
    organizationCount: 1,
    showSwitchOrganization: false,
  };
  assert.equal(sameWorkspaceProjection(null, projection), false);
  assert.equal(sameWorkspaceProjection(projection, { ...projection }), true);
  for (const patch of [
    { organizationId: "7c027631-11d2-44fd-b61a-423c85c6064a" },
    { organizationName: "New name" },
    { role: "manager" },
    { customRoleName: "Desk" },
    { sessionRevision: "new-session" },
    { signedInEmail: null },
    { organizationCount: 2 },
    { showSwitchOrganization: true },
    { announcementSummary: null },
    { announcementSummary: { total: 1, unread: 1, important: null, refreshAfterMs: null } },
    { accessFingerprint: "A".repeat(43) },
    { checkoutCapabilities: { ...projection.checkoutCapabilities, canCollect: false } },
    { messageScope: { ...projection.messageScope, editableSiteIds: [] } },
  ]) {
    assert.equal(sameWorkspaceProjection(projection, { ...projection, ...patch }), false);
  }
  const seeded = { ...projection, announcementSummary: { total: 1, unread: 1, important: null, refreshAfterMs: null } };
  assert.equal(sameWorkspaceProjection(seeded, { ...seeded, announcementSummary: { total: 1, unread: 1, important: null, refreshAfterMs: 500 } }), false);
  assert.equal(sameWorkspaceProjection(seeded, { ...seeded, announcementSummary: { total: 1, unread: 0, important: null, refreshAfterMs: null } }), false);
  assert.equal(sameWorkspaceProjection(seeded, { ...seeded, announcementSummary: { ...seeded.announcementSummary, unreadNotifications: 1 } }), false);
  assert.equal(sameWorkspaceProjection(seeded, {
    ...seeded,
    announcementSummary: { total: 1, unread: 1, important: { id: "a", priority: "important", title: "T", body: "B", publishedAt: "2026-12-17T08:00:00Z", read: false }, refreshAfterMs: null },
  }), false);
});

test("workspace equality keeps a received expiry within tolerance and adopts a changed one", () => {
  const projection = {
    organizationId: ORGANIZATION,
    organizationName: "Gym Track",
    role: "owner",
    customRoleName: undefined,
    signedInEmail: "owner@example.test",
    organizationCount: 1,
    showSwitchOrganization: false,
  };
  const important = { id: "a", priority: "important", title: "T", body: "B", publishedAt: "2026-12-17T08:00:00Z", read: false };
  const summary = { total: 2, unread: 1, important, refreshAfterMs: 60_000 };
  const first = { ...projection, announcementSummary: receivedAnnouncementSummary(summary, 1_000_000) };
  const later = receivedAnnouncementSummary({ ...summary, refreshAfterMs: 59_600 }, 1_000_300);

  assert.deepEqual(first.announcementSummary, { ...summary, receivedAt: 1_000_000, firstReceivedAt: 1_000_000, expiresAt: 1_060_000 });
  assert.equal(sameWorkspaceProjection(first, { ...projection, announcementSummary: later }), true);
  assert.equal(sameWorkspaceProjection(first, {
    ...projection, announcementSummary: receivedAnnouncementSummary({ ...summary, refreshAfterMs: 5_000 }, 1_000_300),
  }), false);
  assert.equal(sameWorkspaceProjection(first, {
    ...projection, announcementSummary: receivedAnnouncementSummary({ ...summary, refreshAfterMs: null }, 1_000_300),
  }), false);
  assert.equal(sameWorkspaceProjection(first, {
    ...projection, announcementSummary: receivedAnnouncementSummary({ ...summary, important: { ...important, body: "Edited" } }, 1_000_000),
  }), false);
  assert.equal(sameWorkspaceProjection(first, {
    ...projection, announcementSummary: receivedAnnouncementSummary({ ...summary, important: { ...important, read: true } }, 1_000_000),
  }), false);
  assert.equal(receivedAnnouncementSummary(null, 1), null);
  assert.equal(receivedAnnouncementSummary(undefined, 1), undefined);
});

test("a page restored from history is known to be older than a reading, and a new answer is not", () => {
  const summary = { total: 2, unread: 2, important: null, refreshAfterMs: null };
  const reading = 2_000;
  assert.equal(receivedBefore(receivedAnnouncementSummary(summary, 1_000), reading), true);
  const restored = receivedAnnouncementSummary(summary, 3_000);
  assert.equal(restored.receivedAt, 3_000);
  assert.equal(receivedBefore(restored, reading), true);
  assert.equal(receivedBefore(receivedAnnouncementSummary({ ...summary, unread: 1 }, 3_000), reading), false);
  assert.equal(receivedBefore(restored, undefined), false);
  assert.equal(receivedBefore(null, reading), false);
  assert.equal(receivedBefore(summary, reading), false);
});

test("allowedPages filters navigation to only pages the role can open and omits an empty Manage group", () => {
  const accountsRole = {
    id: ORGANIZATION,
    name: "Atlas Gym",
    role: "custom",
    status: "active",
    sites: [],
    cashPinRequired: false,
    hasCashPin: false,
    customRole: { id: "00000000-0000-4000-8000-000000000099", name: "Accounts", permissions: ["payments.summary.read"] },
  };
  const accountsNav = dashboardNavigation({
    organizationId: ORGANIZATION,
    role: "custom",
    allowedPages: allowedWorkspacePages(accountsRole),
  });
  assert.deepEqual(keysOf(accountsNav), ["dashboard"]);
  assert.equal(accountsNav.groups.some((group) => group.id === "manage"), false);

  const membersAndPlans = {
    ...accountsRole,
    customRole: { ...accountsRole.customRole, permissions: ["members.read", "plans.read"] },
  };
  const partialNav = dashboardNavigation({
    organizationId: ORGANIZATION,
    role: "custom",
    allowedPages: allowedWorkspacePages(membersAndPlans),
  });
  assert.deepEqual(keysOf(partialNav), ["dashboard", "members", "plans"]);
  assert.equal(keysOf(partialNav).includes("deadlines"), false);
});

test("menu navigation and page predicates stay aligned for every role and permission set", () => {
  const base = {
    id: ORGANIZATION,
    name: "Atlas Gym",
    status: "active",
    sites: [],
    cashPinRequired: false,
    hasCashPin: false,
  };
  const cases = [
    { ...base, role: "owner" },
    { ...base, role: "manager" },
    { ...base, role: "manager", status: "suspended" },
    { ...base, role: "custom", customRole: { id: "r1", name: "Empty", permissions: [] } },
    { ...base, role: "custom", customRole: { id: "r2", name: "Members", permissions: ["members.read"] } },
    { ...base, role: "custom", customRole: { id: "r3", name: "Memberships", permissions: ["memberships.read"] } },
    { ...base, role: "custom", customRole: { id: "r4", name: "Plans", permissions: ["plans.read"] } },
    { ...base, role: "custom", customRole: { id: "r5", name: "Deadlines", permissions: ["members.read", "memberships.read"] } },
    { ...base, role: "custom", status: "suspended", customRole: { id: "r6", name: "DeadlinesSuspended", permissions: ["members.read", "memberships.read"] } },
    { ...base, role: "custom", customRole: { id: "r7", name: "Caissier", permissions: ["members.read", "memberships.read", "plans.read", "periods.read", "payments.collect"] } },
  ];
  for (const org of cases) {
    const navKeys = keysOf(dashboardNavigation({
      organizationId: ORGANIZATION,
      role: org.role,
      allowedPages: allowedWorkspacePages(org),
    }));
    assert.equal(navKeys.includes("members"), canReadMembers(org));
    assert.equal(navKeys.includes("memberships"), canReadMemberships(org));
    assert.equal(navKeys.includes("plans"), canReadPlans(org));
    assert.equal(navKeys.includes("deadlines"), canViewDeadlines(org));
    assert.equal(navKeys.includes("payments"), org.role === "owner");
  }
});

test("sameWorkspaceProjection detects allowedPages permission changes", () => {
  const projection = {
    organizationId: ORGANIZATION,
    organizationName: "Gym Track",
    role: "custom",
    customRoleName: "Desk",
    signedInEmail: "staff@example.test",
    organizationCount: 1,
    showSwitchOrganization: false,
    allowedPages: ["dashboard", "members"],
  };
  assert.equal(sameWorkspaceProjection(projection, { ...projection, allowedPages: ["dashboard", "members"] }), true);
  assert.equal(sameWorkspaceProjection(projection, { ...projection, allowedPages: ["dashboard"] }), false);
  assert.equal(sameWorkspaceProjection(projection, { ...projection, allowedPages: ["dashboard", "members", "plans"] }), false);
});

test("the phone bar keeps up to four daily links and never adds a page the menu does not allow", () => {
  const owner = dashboardNavigation({ organizationId: ORGANIZATION, role: "owner", allowedPages: allowedWorkspacePages({ role: "owner", status: "active" }) });
  assert.deepEqual(quickNavigation(owner).map((item) => item.key), ["dashboard", "members", "deadlines", "payments"]);
  const manager = dashboardNavigation({ organizationId: ORGANIZATION, role: "manager", allowedPages: allowedWorkspacePages({ role: "manager", status: "active" }) });
  assert.deepEqual(quickNavigation(manager).map((item) => item.key), ["dashboard", "members", "deadlines", "receipts"]);
  const closed = dashboardNavigation({ organizationId: ORGANIZATION, role: "custom" });
  assert.deepEqual(quickNavigation(closed), []);
});

test("an omitted allowedPages list fails closed to the Dashboard only", () => {
  for (const role of ["owner", "manager", "custom"]) {
    const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role });
    assert.deepEqual(keysOf(navigation), ["dashboard"], role);
  }
});

test("every owner menu entry resolves its own path to its own active key", () => {
  const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role: "owner", allowedPages: allowedWorkspacePages({ role: "owner", status: "active" }) });
  const items = navigation.groups.flatMap((group) => group.items);
  assert.ok(items.length > 0, "the owner menu has entries in every group");
  assert.ok(items.some((item) => item.key === "closures"), "the owner menu includes Fermetures");
  for (const item of items) {
    const pathname = new URL(item.href, "https://example.test").pathname;
    assert.equal(activeKeyFor(pathname), item.key, `${item.key} (${pathname})`);
  }
});

test("member and membership sub-pages keep their own section active", () => {
  assert.equal(activeKeyFor(`/dashboard/members/${ORGANIZATION}`), "members");
  assert.equal(activeKeyFor(`/dashboard/memberships/${ORGANIZATION}`), "memberships");
  assert.equal(activeKeyFor("/dashboard/memberships"), "memberships");
  assert.equal(activeKeyFor("/dashboard/fees"), "gym");
  assert.equal(activeKeyFor("/dashboard"), "dashboard");
  assert.equal(activeKeyFor("/dashboard/unknown-page"), "dashboard");
});

test("Mon abonnement is an administration entry that only the owner has", () => {
  const navigation = (role) => dashboardNavigation({ organizationId: ORGANIZATION, role, allowedPages: allowedWorkspacePages({ role, status: "active" }) });
  const administration = navigation("owner").groups.find((group) => group.id === "administration");
  assert.deepEqual(administration?.items.find((item) => item.key === "subscription"), {
    key: "subscription", label: "Mon abonnement", href: `/dashboard/subscription?organization=${ORGANIZATION}`,
  });
  for (const role of ["manager", "custom"]) assert.equal(keysOf(navigation(role)).includes("subscription"), false, role);
});
