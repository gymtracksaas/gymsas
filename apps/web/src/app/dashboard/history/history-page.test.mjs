import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Europe/Paris" }],
  cashPinRequired: false, hasCashPin: false,
};
const entry = (n, overrides = {}) => ({
  id: id(n), action: "member.updated", category: "member", createdAt: "2026-12-28T10:00:00.000Z", siteId: id(2),
  actor: { authUserId: user.id, name: "Karim Alaoui" },
  member: { id: id(3), code: "124", name: "Amina B", available: true },
  target: { type: "member", id: id(3), name: null },
  membershipId: null, amountMinor: null, reason: null,
  changes: [{ field: "phone", from: "+212600000001", to: "+212600000002" }],
  erasedFields: [], permissions: null, sites: null, ...overrides,
});

async function render(params = {}, data = {}, status = 200) {
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    if (url.pathname === "/v1/me/context") return Response.json({ user, organizations: [organization], platformAdmin: false });
    if (status !== 200) return Response.json({ code: "SERVICE_UNAVAILABLE" }, { status });
    return Response.json({
      data: { items: [], hasNewer: false, hasOlder: false, ...data },
      workspace: { user, organization, organizationCount: 1, platformAdmin: false },
    }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile("history/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id, ...params }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/[ \n]+/g, " ");
  const links = Object.fromEntries([...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((match) => [match[2], match[1].replaceAll("&amp;", "&")]));
  return { html, text, links, requests };
}

test("the first load takes one request and shows who changed what, where and when", async () => {
  const { html, text, links, requests } = await render({}, { items: [
    entry(1),
    entry(2, { siteId: null, action: "locker.opened", member: null, actor: null, changes: [{ field: "locker", from: "1", to: "2" }] }),
  ] });
  assert.deepEqual(requests.map((url) => `${url.pathname}${url.search}`), ["/history?limit=25"]);
  assert.match(html, /<h1[^>]*>Historique<\/h1>/);
  assert.match(html, /<tr[^>]*aria-label="Karim Alaoui a modifié la fiche du membre 124 · [^"]*11:00:00/);
  assert.match(html, /Auteur inconnu a effectué une action dans la salle · [^"]*(?:10|11):00:00/);
  assert.match(text, /\+212600000001/);
  assert.match(text, /\+212600000002/);
  assert.match(text, /Toute la salle/);
  assert.equal(links["Voir le membre"], `/dashboard/members/${id(3)}?organization=${organization.id}`);
  for (const label of ["Site", "Type d’action", "Du", "Au", "Membre", "Appliquer les filtres"]) assert.ok(text.includes(label), label);
  assert.equal(links["Réinitialiser"], undefined);
  assert.doesNotMatch(text, /[0-9a-f]{8}-[0-9a-f]{4}-|member\.updated|locker/);
});

test("filters reach the API and stay in both page links", async () => {
  const filters = { siteId: id(2), actorAuthUserId: user.id, category: "member", from: "2026-12-01", to: "2026-12-28", member: "124" };
  const { html, links, requests } = await render({ ...filters, afterId: id(8) }, {
    items: [entry(6), entry(5)], hasNewer: true, hasOlder: true, selectedActor: { authUserId: user.id, name: "Karim Alaoui" },
  });
  assert.equal(requests.length, 1);
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), { limit: "25", ...filters, afterId: id(8) });
  const query = (href) => Object.fromEntries(new URL(href, "https://example.test").searchParams);
  assert.deepEqual(query(links["Page précédente"]), { ...filters, beforeId: id(6), organization: organization.id });
  assert.deepEqual(query(links["Page suivante"]), { ...filters, afterId: id(5), organization: organization.id });
  assert.equal(links["Réinitialiser"], `/dashboard/history?organization=${organization.id}`);
  assert.match(html, /du 01\/12\/2026 au 28\/12\/2026/);
  assert.match(html, new RegExp(`name="actorAuthUserId"[^>]*value="${user.id}"`));
});

test("a wrong member or date explains the problem without reading the history", async () => {
  for (const [params, message] of [
    [{ member: "Amina" }, /Saisissez le code du membre/],
    [{ from: "2026-12-02", to: "2026-12-01" }, /La date « Au »/],
  ]) {
    const { html, requests } = await render(params);
    assert.deepEqual(requests.map((url) => url.pathname), ["/v1/me/context"]);
    assert.match(html, message);
    assert.match(html, /aria-describedby="history-filter-issue"/);
    assert.match(html, new RegExp(`value="${Object.values(params)[0]}"`));
    assert.doesNotMatch(html, /Aucune action/);
  }
});

test("empty lists say why they are empty", async () => {
  assert.match((await render()).text, /Les prochaines actions sensibles/);
  assert.match((await render({ member: "124" })).text, /Aucune action ne correspond aux filtres/);
  const past = await render({ category: "site", afterId: id(8) });
  assert.equal(past.links["Voir les actions les plus récentes"], `/dashboard/history?category=site&organization=${organization.id}`);
});

test("a failure keeps the filters and offers a retry, and an invalid address offers the reset", async () => {
  const failed = await render({ category: "payment" }, {}, 503);
  assert.match(failed.text, /Historique indisponible.*Vos filtres sont conservés/);
  assert.match(failed.html, /Réessayer/);
  assert.equal(failed.links["Réinitialiser"], `/dashboard/history?organization=${organization.id}`);
  const invalid = await render({ category: "credential" });
  assert.equal(invalid.requests.length, 0);
  assert.match(invalid.text, /Vérifiez les filtres/);
});
