import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";
import { memberPageResponseValidator, validateMemberPage } from "./contracts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: false,
};

const member = {
  id: id(50),
  organizationId: organization.id,
  siteId: id(2),
  memberCode: "100",
  memberNumber: "GT-000001",
  fullName: "Amine Demo",
  firstName: "Amine",
  lastName: "Demo",
  phone: "+212600000011",
  email: "amine@example.test",
  status: "active",
  createdAt: "2026-10-12T12:00:00.000Z",
  updatedAt: "2026-10-12T12:00:00.000Z",
};

const page = (overrides = {}) => ({ items: [member], limit: 25, offset: 0, hasMore: false, ...overrides });

test("the member page validator keeps the optional owner flag and rejects anything else", () => {
  const withFlag = validateMemberPage(page({ autoArchive: true }));
  assert.equal(withFlag.autoArchive, true);
  assert.equal("autoArchive" in validateMemberPage(page()), false);
  const scoped = memberPageResponseValidator(organization.id, 25, 0);
  assert.equal(scoped(page({ autoArchive: true })).autoArchive, true);
  assert.equal("autoArchive" in scoped(page()), false);
  for (const autoArchive of [false, "true", 1, null]) {
    assert.throws(() => validateMemberPage(page({ autoArchive })), JSON.stringify(autoArchive));
    assert.throws(() => scoped(page({ autoArchive })), JSON.stringify(autoArchive));
  }
  assert.throws(() => scoped(page({
    autoArchive: true,
    items: [{ ...member, organizationId: id(99) }],
  })));
});

async function renderMembers(responsePage) {
  const paths = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(String(url));
    paths.push(pathname);
    return Response.json({
      data: responsePage,
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile("members/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/\s+/g, " ");
  return { html, text, paths };
}

test("the automatic archive entry appears only when the list response carries the flag", async () => {
  const without = await renderMembers(page());
  assert.deepEqual(without.paths, ["/members"]);
  assert.doesNotMatch(without.text, /Archivage automatique/);
  assert.equal(without.html.includes("/dashboard/members/auto-archive"), false);

  const withFlag = await renderMembers(page({ autoArchive: true }));
  assert.deepEqual(withFlag.paths, ["/members"]);
  assert.match(withFlag.text, /Archivage automatique/);
  assert.ok(withFlag.html.includes(`href="/dashboard/members/auto-archive?organization=${organization.id}"`));
});
