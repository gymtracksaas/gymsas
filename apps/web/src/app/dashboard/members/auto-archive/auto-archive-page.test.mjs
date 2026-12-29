import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const owner = {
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
  memberId: id(50 + n),
  fullName: "Youssef Alami",
  memberCode: String(120 + n),
  siteId: id(2),
  ...overrides,
});

const upcoming = (items, overrides = {}) => ({ total: items.length, nextCursor: null, items, ...overrides });
const archived = (items, overrides = {}) => ({ nextCursor: null, items, ...overrides });

function projected(data, organization = owner) {
  return Response.json({
    data,
    workspace: { user, organization, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
}

async function renderPage({ query = {}, respond, organization = owner } = {}) {
  const requests = [];
  globalThis.fetch = async (input) => {
    const url = new URL(String(input));
    requests.push(url);
    return respond ? respond(url) : projected(upcoming([]), organization);
  };
  const html = await renderDashboardFile("members/auto-archive/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id, ...query }),
  });
  const text = html.split("<").map((part) => part.slice(part.indexOf(">") + 1)).join(" ").replace(/\s+/g, " ");
  const hrefs = [...html.matchAll(/href="([^"]*)"/g)].map((match) => match[1].replaceAll("&amp;", "&"));
  const links = Object.fromEntries([...html.matchAll(/<a[^>]*href="([^"]*)"[^>]*>([^<]*)<\/a>/g)].map((match) => [match[2], match[1].replaceAll("&amp;", "&")]));
  return { html, text, hrefs, links, requests };
}

test("the upcoming view reads once and explains every member and the rule", async () => {
  const items = [
    member(1, { fullName: "Youssef Alami", memberCode: "128", siteId: id(2), archiveOn: "2027-07-10", since: "2027-01-10", reason: "coverage_ended" }),
    member(2, { fullName: "Amina Berrada", memberCode: "129", siteId: id(3), archiveOn: "2027-08-01", since: "2027-02-01", reason: "never_subscribed" }),
    member(3, { fullName: "Karim Idrissi", memberCode: "130", siteId: id(2), archiveOn: "2027-09-05", since: "2027-03-05", reason: "returned" }),
    member(4, { fullName: "Salma Alaoui", memberCode: "131", siteId: id(2), archiveOn: "2027-10-06", since: "2027-04-06", reason: "kept" }),
  ];
  const { text, html, hrefs, requests } = await renderPage({
    respond: () => projected(upcoming(items, { total: 12, nextCursor: "cursor-1" })),
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, "/members/auto-archive/upcoming");
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), { limit: "25" });
  assert.equal(requests[0].searchParams.has("offset"), false);
  assert.match(html, /<h1[^>]*>Archivage automatique<\/h1>/);
  assert.match(text, /12 membres seront archivés automatiquement/);
  assert.match(text, /Youssef Alami 128 Centre · Archivage prévu le 10\/07\/2027 Abonnement terminé le 10\/01\/2027/);
  assert.match(text, /Amina Berrada 129 Marina · Archivage prévu le 01\/08\/2027 Inscrit le 01\/02\/2027, sans abonnement/);
  assert.match(text, /Karim Idrissi 130 Centre · Archivage prévu le 05\/09\/2027 Réactivé le 05\/03\/2027, sans nouvel abonnement/);
  assert.match(text, /Salma Alaoui 131 Centre · Archivage prévu le 06\/10\/2027 Archivage repoussé le 06\/04\/2027, sans nouvel abonnement/);
  assert.match(text, /6 mois.*sans action de votre part.*Rien n’est supprimé.*montants impayés.*Réactiver/);
  assert.equal(text.split("Garder").length - 1, 4);
  assert.match(html, /aria-label="Garder : Youssef Alami"/);
  for (const item of items) {
    assert.ok(hrefs.includes(`/dashboard/members/${item.memberId}?organization=${owner.id}`), item.memberId);
  }
  assert.ok(hrefs.includes(`/dashboard/members/auto-archive?organization=${owner.id}`));
  assert.ok(hrefs.includes(`/dashboard/members/auto-archive?organization=${owner.id}&view=archived`));
  assert.equal(hrefs.some((href) => href.includes("offset=")), false);
  assert.doesNotMatch(text, /Auteur inconnu|member\.auto/);
});

test("the archived view shows automatic archives with dates and current status", async () => {
  const items = [
    member(1, { fullName: "Youssef Alami", memberCode: "128", siteId: id(2), archivedAt: "2027-07-10T02:14:05.123Z", stillArchived: true }),
    member(2, { fullName: "Amina Berrada", memberCode: "129", siteId: id(3), archivedAt: "2027-07-11T23:30:00.000Z", stillArchived: false }),
  ];
  const { text, html, hrefs, requests } = await renderPage({
    query: { view: "archived", date: "2027-07-10" },
    respond: () => projected(archived(items)),
  });
  assert.equal(requests.length, 1);
  assert.equal(requests[0].pathname, "/members/auto-archive/archived");
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), { limit: "25", date: "2027-07-10" });
  assert.match(text, /Archivages automatiques du 10\/07\/2027/);
  assert.match(text, /Youssef Alami 128 Centre · Archivé le 10\/07\/2027 Archivé/);
  assert.match(text, /Amina Berrada 129 Marina · Archivé le 11\/07\/2027 Réactivé depuis/);
  assert.doesNotMatch(text, /Garder/);
  for (const item of items) {
    assert.ok(hrefs.includes(`/dashboard/members/${item.memberId}?organization=${owner.id}`), item.memberId);
  }
  assert.ok(html.includes(`href="/dashboard/members/auto-archive?organization=${owner.id}&amp;view=archived&amp;date=2027-07-10"`));
});

test("a cursor page offers one Suite link and never an offset", async () => {
  const upcomingPage = await renderPage({
    query: { after: "cursor-1" },
    respond: () => projected(upcoming([member(1, { archiveOn: "2027-07-10", since: "2027-01-10", reason: "coverage_ended" })], { total: 3, nextCursor: "cursor-2" })),
  });
  assert.deepEqual(Object.fromEntries(upcomingPage.requests[0].searchParams), { limit: "25", after: "cursor-1" });
  assert.deepEqual(upcomingPage.links["Suite"], `/dashboard/members/auto-archive?organization=${owner.id}&after=cursor-2`);
  assert.doesNotMatch(upcomingPage.text, /Page précédente|Page suivante|offset=/);

  const archivedPage = await renderPage({
    query: { view: "archived", date: "2027-07-10", after: "cursor-7" },
    respond: () => projected(archived([member(1, { archivedAt: "2027-07-10T02:14:05.123Z", stillArchived: true })], { nextCursor: "cursor-8" })),
  });
  assert.deepEqual(Object.fromEntries(archivedPage.requests[0].searchParams), { limit: "25", date: "2027-07-10", after: "cursor-7" });
  assert.deepEqual(archivedPage.links["Suite"], `/dashboard/members/auto-archive?organization=${owner.id}&view=archived&date=2027-07-10&after=cursor-8`);
  assert.doesNotMatch(archivedPage.text, /Page précédente|Page suivante|offset=/);
});

test("empty lists explain themselves without inventing a count", async () => {
  const upcomingEmpty = await renderPage({ respond: () => projected(upcoming([])) });
  assert.match(upcomingEmpty.text, /Aucun membre à archiver/);
  assert.doesNotMatch(upcomingEmpty.text, /membres seront archivés automatiquement/);

  const lastPageKept = await renderPage({
    query: { after: "cursor-1" },
    respond: () => projected(upcoming([], { total: 3 })),
  });
  assert.match(lastPageKept.text, /Aucun autre membre sur cette page/);
  assert.doesNotMatch(lastPageKept.text, /Aucun membre à archiver/);
  assert.equal(lastPageKept.links["Revenir au début de la liste"], `/dashboard/members/auto-archive?organization=${owner.id}`);

  const archivedEmpty = await renderPage({
    query: { view: "archived", date: "2027-07-10" },
    respond: () => projected(archived([])),
  });
  assert.match(archivedEmpty.text, /Aucun membre archivé automatiquement/);
  assert.match(archivedEmpty.text, /Aucun membre n’a été archivé automatiquement ce jour-là/);
});

test("a suspended gym stays readable without the Garder action", async () => {
  const suspended = { ...owner, status: "suspended" };
  const { text, html, requests } = await renderPage({
    organization: suspended,
    respond: () => projected(upcoming([member(1, { archiveOn: "2027-07-10", since: "2027-01-10", reason: "coverage_ended" })]), suspended),
  });
  assert.equal(requests.length, 1);
  assert.match(text, /Cette salle est en lecture seule/);
  assert.match(text, /Youssef Alami/);
  assert.doesNotMatch(text, /Garder/);
  assert.ok(html.includes(`/dashboard/members/${id(51)}?organization=${owner.id}`));
});

test("an API failure and an invalid address show the unavailable state", async () => {
  const failed = await renderPage({
    respond: () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 }),
  });
  assert.match(failed.text, /Archivage automatique indisponible/);
  assert.match(failed.text, /Les membres sont temporairement indisponibles/);
  assert.match(failed.html, /data-cleared/);
  assert.equal(failed.requests.length, 1);

  const invalid = await renderPage({
    query: { view: "archived", date: "2027-02-29" },
    respond: () => {
      throw new Error("must not be called");
    },
  });
  assert.match(invalid.text, /Archivage automatique indisponible/);
  assert.equal(invalid.requests.length, 0);
});

test("feature off answers 404 and the page calls notFound", async () => {
  await assert.rejects(
    () => renderPage({ respond: () => Response.json({ code: "NOT_FOUND" }, { status: 404 }) }),
    (error) => error.digest === "NEXT_HTTP_ERROR_FALLBACK;404",
  );
});

test("a non-owner gets the existing refusal without the page data", async () => {
  const manager = { ...owner, role: "manager" };
  const { html, text, requests } = await renderPage({
    respond: (url) => url.pathname === "/v1/me/context"
      ? Response.json({ user, organizations: [manager], platformAdmin: false })
      : Response.json({ code: "FORBIDDEN" }, { status: 403 }),
  });
  assert.match(html, new RegExp(`data-shell="${owner.id}"`));
  assert.match(text, /Accès refusé/);
  assert.match(text, /Seul le propriétaire de la salle peut ouvrir l’archivage automatique/);
  assert.doesNotMatch(html, /data-cleared/);
  assert.equal(requests.filter((url) => url.pathname === "/v1/me/context").length, 1);
  assert.equal(requests[0].pathname, "/members/auto-archive/upcoming");
});
