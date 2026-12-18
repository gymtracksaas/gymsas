import test from "node:test";
import assert from "node:assert/strict";

import { dashboardNavigation, matchesWorkspaceSelection, receivedAnnouncementSummary, sameWorkspaceProjection } from "./dashboard-navigation-model.ts";

const ORGANIZATION = "00000000-0000-4000-8000-000000000001";

const keysOf = (navigation) =>
  navigation.groups.flatMap((group) => group.items.map((item) => item.key));

test("the owner navigation carries the Caisse ledger entry with the selected organization", () => {
  const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role: "owner", organizationCount: 1 });
  const organizationGroup = navigation.groups.find((group) => group.id === "organization");
  const payments = organizationGroup?.items.find((item) => item.key === "payments");
  assert.ok(payments, "the Owner sidebar has a Caisse entry");
  assert.equal(payments.label, "Caisse");
  assert.equal(payments.href, `/dashboard/payments?organization=${encodeURIComponent(ORGANIZATION)}`,
    "the entry preserves the verified organization selection");
});

test("non-owner roles have no Caisse entry and no organization group", () => {
  for (const role of ["manager", "custom"]) {
    const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role, organizationCount: 1 });
    assert.equal(
      keysOf(navigation).includes("payments"),
      false,
      `${role} never sees the ledger entry`,
    );
    assert.equal(
      navigation.groups.some((group) => group.id === "organization"),
      false,
    );
  }
});

test("the deadlines entry stays available to every staff role", () => {
  for (const role of ["owner", "manager", "custom"]) {
    const navigation = dashboardNavigation({ organizationId: ORGANIZATION, role, organizationCount: 1 });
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
    { announcementSummary: { total: 1, important: null, refreshAfterMs: null } },
    { accessFingerprint: "A".repeat(43) },
  ]) {
    assert.equal(sameWorkspaceProjection(projection, { ...projection, ...patch }), false);
  }
  const seeded = { ...projection, announcementSummary: { total: 1, important: null, refreshAfterMs: null } };
  assert.equal(sameWorkspaceProjection(seeded, { ...seeded, announcementSummary: { total: 1, important: null, refreshAfterMs: 500 } }), false);
  assert.equal(sameWorkspaceProjection(seeded, {
    ...seeded,
    announcementSummary: { total: 1, important: { id: "a", priority: "important", title: "T", body: "B", publishedAt: "2026-12-17T08:00:00Z" }, refreshAfterMs: null },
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
  const important = { id: "a", priority: "important", title: "T", body: "B", publishedAt: "2026-12-17T08:00:00Z" };
  const summary = { total: 2, important, refreshAfterMs: 60_000 };
  const first = { ...projection, announcementSummary: receivedAnnouncementSummary(summary, 1_000_000) };
  const later = receivedAnnouncementSummary({ ...summary, refreshAfterMs: 59_600 }, 1_000_300);

  assert.deepEqual(first.announcementSummary, { ...summary, receivedAt: 1_000_000, expiresAt: 1_060_000 });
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
  assert.equal(receivedAnnouncementSummary(null, 1), null);
  assert.equal(receivedAnnouncementSummary(undefined, 1), undefined);
});
