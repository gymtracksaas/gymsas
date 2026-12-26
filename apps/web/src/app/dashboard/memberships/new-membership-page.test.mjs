import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const active = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};

const LIST_LINK = new RegExp(`<a[^>]*href="/dashboard/memberships\\?organization=${active.id}"[^>]*>`, "g");

async function creation(organization, inDialog) {
  globalThis.fetch = async () => Response.json({
    data: { items: [], limit: 100, offset: 0, hasMore: false },
    workspace: { user, organization, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  const html = await renderDashboardFile("memberships/new/screen.tsx", "NewMembershipScreen", {
    searchParams: Promise.resolve({ organization: organization.id }), inDialog,
  });
  return { html, links: html.match(LIST_LINK)?.length ?? 0 };
}

for (const [state, organization, message, dialogLinks] of [
  ["an open gym", active, /Choisissez un site pour voir ses membres/, 1],
  ["a read-only gym", { ...active, status: "suspended" }, /Cette salle est en lecture seule/, 0],
  ["a gym without an active site", { ...active, sites: [] }, /Aucun site actif autorisé/, 0],
]) {
  test(`membership creation in ${state} has one way back to the gym's list on its own page`, async () => {
    const page = await creation(organization, false);
    assert.match(page.html, message);
    assert.equal(page.links, 1);
    const dialog = await creation(organization, true);
    assert.match(dialog.html, message);
    assert.doesNotMatch(dialog.html, /data-shell/);
    assert.equal(dialog.links, dialogLinks);
  });
}
