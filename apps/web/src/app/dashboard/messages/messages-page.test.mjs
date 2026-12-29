import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const { restoreMessageTextAction, saveMessageTextAction } = await import("./actions.ts");
const { sampleMessage } = await import("./sample-message.ts");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const requests = [];
const searches = [];
let respond;
beforeEach(() => {
  requests.length = 0;
  searches.length = 0;
  globalThis.fetch = async (input, init = {}) => {
    const { pathname } = new URL(String(input));
    searches.push(new URL(String(input)).search);
    requests.push({ call: `${init.method ?? "GET"} ${pathname}`, body: init.body ? JSON.parse(String(init.body)) : null });
    return respond(pathname);
  };
});
const calls = () => requests.map(({ call }) => call);

async function render(items, overrides = {}) {
  respond = () => Response.json({
    data: { items },
    workspace: { user, organization: { ...organization, ...overrides }, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  return renderDashboardFile("messages/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
}

test("the owner sees the six messages, the default text and a preview after one read", async () => {
  const html = await render([]);
  assert.deepEqual(calls(), ["GET /message-texts"]);
  assert.equal(searches[0], "?include=closure");
  assert.match(html, /<h1[^>]*>Messages WhatsApp<\/h1>/);
  for (const label of ["Bienvenue", "Fin d’abonnement proche", "Invitation à revenir", "Paiement à régler", "Reçu", "Fermeture de la salle", "Texte par défaut", "Enregistrer", "Code du membre"]) assert.ok(html.includes(label), label);
  assert.match(html, /Bienvenue chez Atlas Gym, Fatima ! Votre code membre est 102\./);
  assert.doesNotMatch(html, /Rétablir le texte par défaut|Assurance/);
});

test("a changed text can be restored, and a read-only gym changes nothing", async () => {
  const items = [{ message: "welcome", language: "fr", body: "Salut {prenom}", closing: null }];
  const html = await render(items);
  assert.match(html, /Texte de votre salle/);
  assert.match(html, /Rétablir le texte par défaut/);
  assert.match(html, /Salut Fatima/);
  const closed = await render(items, { status: "suspended" });
  assert.match(closed, /Cette salle est en lecture seule\./);
  assert.doesNotMatch(closed, />Enregistrer<|Rétablir le texte par défaut/);
});

test("a manager is refused and a failure offers a retry", async () => {
  const refused = await render([], { role: "manager" });
  assert.match(refused, /Votre rôle ne donne pas accès à la page Messages WhatsApp\./);
  assert.doesNotMatch(refused, /<textarea/);
  respond = () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
  const failed = await renderDashboardFile("messages/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  assert.match(failed, /Messages WhatsApp indisponibles/);
  assert.match(failed, /Réessayer/);
});

test("saving sends one checked text and returns what the API stored", async () => {
  const saved = { message: "receipt", language: "darija", body: "Salam {prenom}\n💪", closing: "سلام" };
  respond = () => Response.json(saved);
  assert.deepEqual(await saveMessageTextAction(id(1), "receipt", "darija", { body: " Salam {prenom}\r\n💪 ", closing: "سلام " }), { ok: true, saved });
  assert.deepEqual(requests, [{ call: "PUT /message-texts/receipt/darija", body: { body: saved.body, closing: saved.closing } }]);
});

test("a wrong text or target never reaches the API", async () => {
  const empty = await saveMessageTextAction(id(1), "ending", "fr", { body: " ", closing: null });
  assert.deepEqual(empty, { ok: false, field: "body", message: "Écrivez un texte." });
  assert.equal((await saveMessageTextAction(id(1), "ending", "fr", { body: "{unknown}", closing: null })).field, "body");
  assert.equal((await saveMessageTextAction(id(1), "insurance", "fr", { body: "a", closing: null })).ok, false);
  assert.equal((await restoreMessageTextAction(id(1), "../members", "fr")).ok, false);
  assert.deepEqual(requests, []);
});

test("restoring deletes only the shown message in the shown language", async () => {
  respond = () => new Response(null, { status: 204 });
  assert.deepEqual(await restoreMessageTextAction(id(1), "ending", "en"), { ok: true });
  assert.deepEqual(calls(), ["DELETE /message-texts/ending/en"]);
});

test("a refusal and a lost answer are explained differently", async () => {
  const text = { body: "Bonjour", closing: null };
  respond = () => Response.json({ code: "FORBIDDEN" }, { status: 403 });
  assert.match((await saveMessageTextAction(id(1), "ending", "fr", text)).message, /Seul le propriétaire.*Rien n’a été enregistré/);
  assert.match((await restoreMessageTextAction(id(1), "ending", "fr")).message, /Seul le propriétaire/);
  respond = () => { throw new TypeError("network"); };
  assert.match((await saveMessageTextAction(id(1), "ending", "fr", text)).message, /pas pu confirmer.*conservé/);
  assert.match((await restoreMessageTextAction(id(1), "ending", "fr")).message, /pas pu confirmer/);
  respond = () => Response.json({ message: "welcome", language: "fr", body: "Bonjour", closing: null });
  assert.match((await saveMessageTextAction(id(1), "ending", "fr", text)).message, /pas pu confirmer/);
});

test("the receipt preview always keeps the amount, dates and number", () => {
  const preview = sampleMessage("Atlas Gym", "receipt", "fr", { body: "Merci {prenom}", closing: "À bientôt" });
  assert.match(preview, /^Merci Fatima\n\n[\s\S]*200,00\sMAD[\s\S]*\n\nÀ bientôt$/);
  assert.match(sampleMessage("Atlas Gym", "receipt", "fr", { body: "", closing: null }), /31\/12\/2026/);
});
