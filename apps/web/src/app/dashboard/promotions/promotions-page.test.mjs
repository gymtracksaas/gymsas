import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const { changeOfferAction, saveOfferAction } = await import("./actions.ts");
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const plan = (overrides = {}) => ({ id: id(30), name: "Mensuel", isActive: true, priceMinor: "25000", offerPriceMinor: "20000", ...overrides });
const offer = (n, overrides = {}) => ({
  id: id(n), name: `Offre ${n}`, audience: "new", reduction: "percent", amountMinor: null, percentOff: 20,
  startsOn: "2026-09-01", endsOn: "2026-09-30", state: "active", uses: 0, collectedMinor: "0", plans: [plan()], ...overrides,
});
const terms = {
  name: "Rentrée", audience: "new", reduction: "percent", amount: null, percentOff: 20, startsOn: null, endsOn: null, planIds: [id(30)],
};
const requests = [];
let respond;
beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = async (input, init = {}) => {
    const { pathname, search } = new URL(String(input));
    requests.push({ call: `${init.method ?? "GET"} ${pathname}${search}`, body: init.body ? JSON.parse(String(init.body)) : null });
    return respond();
  };
});
const calls = () => requests.map(({ call }) => call);

async function render(items, { page = {}, offset, ...overrides } = {}) {
  respond = () => Response.json({
    data: { items, limit: 25, offset: Number(offset ?? 0), hasMore: false, ...page },
    workspace: { user, organization: { ...organization, ...overrides }, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  return renderDashboardFile("promotions/page.tsx", "default", {
    searchParams: Promise.resolve({ organization: organization.id, ...(offset ? { offset } : {}) }),
  });
}

test("the owner sees each offer with its state, dates and prices after one read", async () => {
  const html = await render([
    offer(20),
    offer(21, { state: "planned", startsOn: null, endsOn: null, audience: "all", reduction: "amount", amountMinor: "5000", percentOff: null }),
    offer(22, { state: "ended", plans: [plan({ name: "Annuel" })] }),
  ]);
  assert.deepEqual(calls(), ["GET /offers?limit=25&offset=0"]);
  assert.match(html, /<h1[^>]*>Promotions<\/h1>/);
  for (const text of ["En cours", "Prévue", "Terminée", "20 % de réduction", "50,00\u00a0MAD de réduction", "Nouveaux membres et renouvellements", "Du 01/09/2026 au 30/09/2026 inclus", "À démarrer par vous", "Créer une offre", "Annuel"]) {
    assert.ok(html.includes(text), text);
  }
  assert.equal(html.match(/<strong[^>]*>200,00\u00a0MAD<\/strong>/g)?.length, 2, "an ended offer shows no price");
  for (const [name, actions] of [["Offre 20", ["Arrêter", "Modifier", "Copier"]], ["Offre 21", ["Démarrer", "Modifier", "Copier", "Supprimer"]], ["Offre 22", ["Copier", "Supprimer"]]]) {
    const shown = ["Démarrer", "Arrêter", "Modifier", "Copier", "Supprimer"].filter((action) => html.includes(`aria-label="${action} l’offre ${name}"`));
    assert.deepEqual(shown, actions, name);
  }
});

test("a plan whose price changed is explained, and an empty list says so", async () => {
  assert.match(await render([offer(20, { plans: [plan({ offerPriceMinor: null, isActive: false })] })]), /Mensuel \(inactive\)[\s\S]*Pas de réduction : le prix de cette formule a changé/);
  assert.match(await render([]), /Aucune offre pour le moment/);
});

test("an offer already used shows its result and cannot be deleted", async () => {
  const html = await render([
    offer(20, { state: "ended", uses: 2, collectedMinor: "40000" }), offer(21, { state: "ended" }), offer(22, { state: "planned" }),
  ]);
  assert.match(html, /Utilisée 2 fois · 400,00\u00a0MAD encaissés/);
  assert.equal(html.match(/Pas encore utilisée/g)?.length, 1, "a planned offer has no result yet");
  assert.doesNotMatch(html, /Supprimer l’offre Offre 20/);
  assert.match(html, /Supprimer l’offre Offre 21/);
});

test("an empty later page never says that the gym has no offer", async () => {
  const html = await render([], { offset: "25" });
  assert.match(html, /Aucune offre sur cette page/);
  assert.doesNotMatch(html, /Aucune offre pour le moment/);
});

test("a second page keeps its offset and links back", async () => {
  const html = await render([offer(20)], { offset: "25" });
  assert.deepEqual(calls(), ["GET /offers?limit=25&offset=25"]);
  assert.match(html, /offset=0[^>]*>Page précédente/);
  assert.doesNotMatch(html, /Page suivante/);
});

test("a read-only gym changes nothing, a manager is refused and a failure offers a retry", async () => {
  const closed = await render([offer(20)], { status: "suspended" });
  assert.match(closed, /Cette salle est en lecture seule\./);
  assert.doesNotMatch(closed, /<button/);
  assert.match(await render([], { role: "manager" }), /Votre rôle ne donne pas accès à la page Promotions\./);
  respond = () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
  const failed = await renderDashboardFile("promotions/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  assert.match(failed, /Promotions indisponibles/);
  assert.match(failed, /Réessayer/);
});

test("saving creates or replaces with exactly the fields of the API", async () => {
  respond = () => Response.json({ id: id(20) }, { status: 201 });
  assert.deepEqual(await saveOfferAction(id(1), null, { ...terms, organizationId: id(9) }), { ok: true });
  respond = () => new Response(null, { status: 204 });
  assert.deepEqual(await saveOfferAction(id(1), id(20), terms), { ok: true });
  assert.deepEqual(requests, [{ call: "POST /offers", body: terms }, { call: `PUT /offers/${id(20)}`, body: terms }]);
});

test("starting, stopping and deleting make one request each", async () => {
  respond = () => new Response(null, { status: 204 });
  for (const change of ["start", "stop", "delete"]) assert.deepEqual(await changeOfferAction(id(1), id(20), change), { ok: true }, change);
  assert.deepEqual(requests, [
    { call: `PUT /offers/${id(20)}/state`, body: { state: "active" } },
    { call: `PUT /offers/${id(20)}/state`, body: { state: "ended" } },
    { call: `DELETE /offers/${id(20)}`, body: null },
  ]);
});

test("a wrong target never reaches the API, and each refusal says what to do", async () => {
  assert.equal((await saveOfferAction(id(1), "../members", terms)).ok, false);
  assert.equal((await changeOfferAction(id(1), id(20), "archive")).ok, false);
  assert.deepEqual(requests, []);
  for (const [status, code, message, refresh] of [
    [400, "OFFER_PRICE_INVALID", /Le prix d’une formule a changé/, true],
    [400, "VALIDATION_ERROR", /ont été refusées/, false],
    [403, "FORBIDDEN", /Seul le propriétaire/, false],
    [404, "NOT_FOUND", /n’existe plus/, true],
    [409, "ORGANIZATION_NOT_ACTIVE", /lecture seule/, false],
    [409, "BUSINESS_CONFLICT", /terminée.*copier/, true],
    [503, "SERVICE_UNAVAILABLE", /pas pu confirmer.*Vérifiez la liste/, true],
  ]) {
    respond = () => Response.json({ code }, { status });
    const result = await saveOfferAction(id(1), id(20), terms);
    assert.equal(result.ok, false, code);
    assert.match(result.message, message);
    assert.equal(result.refresh, refresh, code);
  }
  respond = () => Response.json({ code: "BUSINESS_CONFLICT" }, { status: 409 });
  assert.match((await changeOfferAction(id(1), id(20), "delete")).message, /ne peut pas être supprimée.*arrêter/);
});
