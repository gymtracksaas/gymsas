import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [
    { id: id(2), name: "Centre", timezone: "Africa/Casablanca" },
    { id: id(3), name: "Marina", timezone: "Africa/Casablanca" },
  ],
  cashPinRequired: false,
  hasCashPin: false,
};
const member = (n, overrides = {}) => ({
  id: id(50 + n), organizationId: organization.id, siteId: id(2), memberNumber: `GT-${String(n).padStart(6, "0")}`,
  firstName: "Amine", lastName: "Demo", phone: "+212600000011", email: "amine@example.test", status: "active",
  createdAt: "2026-10-12T12:00:00.000Z", updatedAt: "2026-10-12T12:00:00.000Z", ...overrides,
});
const page = (items) => ({ items, limit: 25, offset: 0, hasMore: false });

async function render(file, responses) {
  const paths = [];
  globalThis.fetch = async (url) => {
    const { pathname } = new URL(String(url));
    paths.push(pathname);
    return Response.json({
      data: responses[pathname],
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", {
    params: Promise.resolve({ memberId: id(51) }),
    searchParams: Promise.resolve({ organization: organization.id }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/\s+/g, " ");
  return { text, paths };
}

test("members with the same name are told apart by number, phone and site in one request", async () => {
  const { text, paths } = await render("members/page.tsx", {
    "/members": page([
      member(11),
      member(12, { siteId: id(3), phone: null }),
      member(1234567, { id: id(60), siteId: id(4), status: "inactive" }),
    ]),
  });
  assert.match(text, /Amine Demo GT-000011 \+212600000011 · Centre Actif Voir le membre/);
  assert.match(text, /Amine Demo GT-000012 Sans téléphone · Marina Actif Voir le membre/);
  assert.match(text, /Amine Demo GT-1234567 \+212600000011 · Ancien site autorisé Inactif Voir le membre/);
  assert.doesNotMatch(text, /amine@example\.test/);
  assert.deepEqual(paths, ["/members"]);
});

test("the member page shows the number beside the name and keeps its other details", async () => {
  const { text, paths } = await render("members/[memberId]/page.tsx", {
    [`/members/${id(51)}`]: member(1),
    "/memberships": page([]),
  });
  assert.match(text, /Amine Demo GT-000001 active/);
  assert.match(text, /Téléphone \+212600000011 E-mail amine@example\.test Site Centre/);
  assert.deepEqual(paths.sort(), [`/members/${id(51)}`, "/memberships"]);
});

test("both pages work with the previous API, which sends no member number", async () => {
  const previous = member(1);
  delete previous.memberNumber;
  const list = await render("members/page.tsx", { "/members": page([previous]) });
  assert.match(list.text, /Amine Demo \+212600000011 · Centre Actif Voir le membre/);
  const detail = await render("members/[memberId]/page.tsx", { [`/members/${id(51)}`]: previous, "/memberships": page([]) });
  assert.match(detail.text, /Amine Demo active/);
  for (const { text } of [list, detail]) assert.doesNotMatch(text, /GT-/);
});
