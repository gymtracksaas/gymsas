import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);
const { countRecipients, loadReaders, searchPeople } = await import("./audience-actions.ts");
const { submitAnnouncement } = await import("./actions.ts");

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }], cashPinRequired: false, hasCashPin: false,
};
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  respond = () => { throw new Error("no API answer configured"); };
  globalThis.fetch = async (url, init = {}) => {
    const { pathname, search } = new URL(String(url));
    calls.push({ path: pathname + decodeURIComponent(search), body: init.body && JSON.parse(String(init.body)) });
    return respond();
  };
});
const failure = (status) => Response.json({ statusCode: status, message: "refused" }, { status });

test("the recipient count makes one read for the chosen audience", async () => {
  respond = () => Response.json({ recipients: 3 });
  assert.equal(await countRecipients(organization.id, null, { kind: "everyone" }), 3);
  assert.equal(await countRecipients(organization.id, null, { kind: "roles", ids: [id(20), id(21)] }), 3);
  assert.deepEqual(calls.map(({ path }) => path), [
    "/announcements/recipients?kind=everyone",
    `/announcements/recipients?kind=roles&ids=${id(20)},${id(21)}`,
  ]);
});

test("an unknown recipient count is never shown as a number", async () => {
  for (const answer of [failure(403), failure(400), failure(503), Response.json({}), Response.json({ recipients: -1 }), Response.json({ recipients: "3" })]) {
    respond = () => answer;
    assert.equal(await countRecipients(organization.id, null, { kind: "everyone" }), null);
  }
  respond = () => Response.json({ recipients: 0 });
  assert.equal(await countRecipients(organization.id, null, { kind: "everyone" }), 0);
});

test("a changed session or a malformed audience makes no request", async () => {
  assert.equal(await countRecipients(organization.id, "other", { kind: "everyone" }), null);
  assert.equal(await countRecipients("not-a-uuid", null, { kind: "everyone" }), null);
  for (const audience of [null, { kind: "team" }, { kind: "roles" }, { kind: "roles", ids: [] }, { kind: "people", ids: ["1&kind=everyone"] },
    { kind: "people", ids: Array.from({ length: 101 }, (_, index) => id(index + 100)) }]) {
    assert.equal(await countRecipients(organization.id, null, audience), null);
  }
  assert.equal(await searchPeople(organization.id, "other", "", 0), null);
  assert.equal(await searchPeople(organization.id, null, "x".repeat(101), 0), null);
  assert.equal(await searchPeople(organization.id, null, "", -1), null);
  assert.equal(calls.length, 0);
});

test("the people search reads one page of active staff without the owner", async () => {
  const person = {
    id: id(30), organizationId: organization.id, authUserId: id(31), displayName: "Amina", contactEmail: "amina@example.test",
    customRoleId: id(20), customRoleName: "Accueil", assignmentRevision: 1, role: null, status: "active", revokedAt: null,
    siteIds: [], createdAt: "2026-10-12T12:00:00.000Z",
  };
  respond = () => Response.json({ items: [person], limit: 25, offset: 25, hasMore: true });
  assert.deepEqual(await searchPeople(organization.id, null, " Ami ", 25), {
    items: [{ id: id(30), name: "Amina", email: "amina@example.test" }], hasMore: true,
  });
  assert.deepEqual(calls.map(({ path }) => path), ["/staff?limit=25&offset=25&excludeOwner=true&activeOnly=true&q=Ami"]);
  respond = () => Response.json({ items: [{ ...person, organizationId: id(99) }], limit: 25, offset: 0, hasMore: false });
  assert.equal(await searchPeople(organization.id, null, "", 0), null, "a person of another gym is never offered");
});

test("publishing sends the audience, and a refusal differs from an unconfirmed result", async () => {
  const command = {
    kind: "publish", priority: "normal", title: "Titre", body: "Message", expiresAt: null, key: id(40), audience: { kind: "people", ids: [id(30)] },
  };
  const send = () => submitAnnouncement(organization.id, null, command);
  respond = () => Response.json({ id: id(41) }, { status: 201 });
  assert.equal(await send(), "done");
  assert.deepEqual(calls.at(-1).body, { priority: "normal", title: "Titre", body: "Message", audience: { kind: "people", ids: [id(30)] }, expiresAt: null });
  respond = () => failure(400);
  assert.equal(await send(), "refused");
  for (const status of [409, 500, 503]) {
    respond = () => failure(status);
    assert.equal(await send(), "unconfirmed", String(status));
  }
});

const announcement = (n, audience, overrides = {}) => ({
  id: id(n), priority: "normal", title: `Annonce ${n}`, body: "Message", publishedAt: "2026-12-20T10:00:00.000Z",
  withdrawnAt: null, expired: false, expiresAt: null, siteIds: null, audience, readings: { recipients: 4, read: 2 }, ...overrides,
});
const text = (html) => html.replaceAll("<!-- -->", "").split("<")
  .map((piece) => piece.slice(piece.indexOf(">") + 1).trim()).filter(Boolean).join(" | ");
async function announcementsPage(items) {
  respond = () => Response.json({
    data: { items, limit: 20, offset: 0, hasMore: false },
    workspace: { user, organization, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  const html = await renderDashboardFile("announcements/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id }),
  });
  assert.deepEqual(calls.map(({ path }) => path), ["/announcements/history?limit=20&offset=0"], "opening the page reads only the history");
  return text(html);
}

test("the page offers four audiences and names each past audience", async () => {
  const people = (total) => Array.from({ length: total }, (_, index) => ({ id: id(60 + index), name: `Personne ${index}`, email: `p${index}@example.test` }));
  const page = await announcementsPage([
    announcement(50, { kind: "everyone", targets: [] }),
    announcement(51, { kind: "sites", targets: [{ id: id(2), name: "Centre" }] }),
    announcement(52, { kind: "roles", targets: [{ id: id(20), name: "Accueil" }, { id: id(21), name: "Coach" }] }),
    announcement(53, { kind: "people", targets: [{ id: id(30), name: "Amina", email: "amina@example.test" }, { id: id(31), name: null, email: "sans-nom@example.test" }] }),
    announcement(54, { kind: "roles", targets: [] }),
    announcement(55, { kind: "people", targets: people(11) }),
  ]);
  const form = page.slice(page.indexOf("Destinataires"), page.indexOf("Priorité"));
  assert.deepEqual(form.split(" | ").slice(-5, -1), ["Toute l’équipe", "Sites", "Rôles", "Personnes"]);
  const history = page.slice(page.indexOf("Historique"));
  for (const label of ["| Toute l’équipe |", "Sites : Centre", "Rôles : Accueil, Coach",
    "Personnes : Amina (amina@example.test), sans-nom@example.test", "Rôles : Rôle supprimé", "Personnes : 11 sélections"]) {
    assert.ok(history.includes(label), label);
  }
});

test("the recipient count warns when nobody else receives the announcement and offers a retry when unknown", async () => {
  const shown = async (count, kind = "roles") => text(await renderDashboardFile("announcements/audience-field.tsx", "RecipientCount", { kind, count, onRetry() {} }));
  assert.equal(await shown(undefined), "Calcul du nombre de destinataires…");
  assert.equal(await shown(null), "Nombre de destinataires indisponible. | Réessayer");
  assert.match(await shown(0), /^Attention : personne d’autre que vous ne recevra cette annonce/);
  assert.match(await shown(0, "people"), /Choisissez au moins une personne active/);
  assert.equal(await shown(1), "1 personne recevra cette annonce, en plus de vous.");
  assert.equal(await shown(12), "12 personnes recevront cette annonce, en plus de vous.");
});

test("the history shows readings, recipients and untracked announcements without another request", async () => {
  const everyone = { kind: "everyone", targets: [] };
  const page = await announcementsPage([
    announcement(50, everyone),
    announcement(51, everyone, { readings: { recipients: 4, read: 0 }, withdrawnAt: "2026-12-21T10:00:00.000Z" }),
    announcement(52, everyone, { readings: { recipients: 0, read: 0 } }),
    announcement(53, everyone, { readings: null }),
  ]);
  const card = (n) => page.slice(page.indexOf(`Annonce ${n} |`), n === 53 ? undefined : page.indexOf(`Annonce ${n + 1} |`));
  assert.match(card(50), /\| 2 \/ 4 lues \| Voir les lectures/);
  assert.match(card(51), /\| 0 \/ 4 lues \| Voir les lectures/);
  assert.match(card(52), /\| Aucun destinataire/);
  assert.doesNotMatch(card(52), /Voir les lectures/);
  assert.match(card(53), /\| Lectures non suivies/);
  assert.doesNotMatch(card(53), /Voir les lectures/);
});

test("history refuses calendar rollover for publication, withdrawal and expiry", async () => {
  for (const key of ["publishedAt", "withdrawnAt", "expiresAt"]) {
    calls.length = 0;
    const item = announcement(50, { kind: "everyone", targets: [] }, { [key]: "2026-02-30T12:00:00+01:00" });
    assert.match(await announcementsPage([item]), /Annonces indisponibles/);
  }
});

test("a history with unusable readings is refused, not guessed", async () => {
  for (const readings of [undefined, {}, { recipients: 1, read: 2 }, { recipients: -1, read: 0 }, { recipients: "4", read: 2 }]) {
    calls.length = 0;
    assert.match(await announcementsPage([announcement(50, { kind: "everyone", targets: [] }, { readings })]), /Annonces indisponibles/);
  }
});

test("the list of readings keeps the order of the API and shows Morocco time", async () => {
  const items = [
    { id: id(30), name: "Karim", email: "karim@example.test", readAt: null },
    { id: id(31), name: null, email: null, readAt: null },
    { id: id(32), name: "Salma", email: null, readAt: "2025-12-20T11:42:00.000Z" },
  ];
  respond = () => Response.json({ items, limit: 100, offset: 100, hasMore: true });
  const page = await loadReaders(organization.id, null, id(50), 100);
  assert.deepEqual(calls.map(({ path }) => path), [`/announcements/${id(50)}/readers?limit=100&offset=100`]);
  assert.equal(page.hasMore, true);
  assert.deepEqual(page.items.map(({ name, readLabel }) => [name, readLabel === null]), [
    ["Karim (karim@example.test)", true], ["Personne sans nom", true], ["Salma", false],
  ]);
  assert.match(page.items[2].readLabel, /20.*2025.*12:42/);
});

test("the list of readings is never guessed and never asked with a malformed request", async () => {
  const valid = { items: [], limit: 100, offset: 0, hasMore: false };
  for (const answer of [failure(403), failure(404), failure(503), Response.json({ ...valid, offset: 100 }), Response.json({ ...valid, hasMore: null }),
    Response.json({ ...valid, items: [{ id: id(30), name: "Karim", email: null }] }), Response.json({ ...valid, items: [{ name: "Karim", readAt: null }] }),
    Response.json({ ...valid, items: [{ id: id(30), name: "Karim", email: null, readAt: "2026-02-30T12:00:00Z" }] }),
    Response.json({ ...valid, items: [{ id: id(30), name: "Karim", email: null, readAt: "midi" }] })]) {
    respond = () => answer;
    assert.equal(await loadReaders(organization.id, null, id(50), 0), null);
  }
  calls.length = 0;
  assert.equal(await loadReaders(organization.id, "other", id(50), 0), null);
  assert.equal(await loadReaders(organization.id, null, "../staff", 0), null);
  assert.equal(await loadReaders(organization.id, null, id(50), -1), null);
  assert.equal(calls.length, 0);
});

test("a history without a readable audience is refused, not guessed", async () => {
  for (const audience of [undefined, null, { kind: "team", targets: [] }, { kind: "roles" }, { kind: "roles", targets: [{ name: "Accueil" }] }]) {
    calls.length = 0;
    assert.match(await announcementsPage([announcement(50, audience)]), /Annonces indisponibles/);
  }
});
