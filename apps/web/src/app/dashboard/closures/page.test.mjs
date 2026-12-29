import assert from "node:assert/strict";
import test, { beforeEach } from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
signInForPageRender(user);

const organization = {
  id: id(1), name: "Atlas Gym", role: "owner", status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false, hasCashPin: false,
};
const closure = {
  id: id(20), siteId: id(2), siteName: "Centre", startsOn: "2026-02-10", endsOn: "2026-02-14",
  reason: "Travaux", closureDays: 5, createdAt: "2026-02-01T10:00:00.000Z",
  activeExtensionCount: 0, undoneExtensionCount: 0,
};
const requests = [];
let respond;
beforeEach(() => {
  requests.length = 0;
  globalThis.fetch = async (input) => {
    const { pathname, search } = new URL(String(input));
    requests.push({ pathname, search });
    return respond(pathname);
  };
});
const calls = () => requests.map(({ pathname }) => pathname);

async function render(items, overrides = {}) {
  respond = () => Response.json({
    data: { items, limit: 25, offset: 0, hasMore: false },
    workspace: { user, organization: { ...organization, ...overrides }, organizationCount: 1, platformAdmin: false },
  }, { headers: { "x-gymtrack-workspace": "selected" } });
  return renderDashboardFile("closures/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
}

test("the owner sees the closure form, the list and the empty state after one read", async () => {
  const html = await render([]);
  assert.deepEqual(calls(), ["/closures"]);
  assert.equal(requests[0]?.search, "?limit=25&offset=0");
  assert.match(html, /<h1[^>]*>Fermetures<\/h1>/);
  for (const label of ["Nouvelle fermeture", "Site", "Motif", "Du", "Au", "Afficher l’aperçu", "Fermetures enregistrées", "Aucune fermeture pour le moment"]) {
    assert.ok(html.includes(label), label);
  }
});

test("a closure is listed and a suspended gym is read-only", async () => {
  const html = await render([closure]);
  assert.match(html, /Centre/);
  assert.match(html, /du 10\/02\/2026 au 14\/02\/2026/);
  assert.match(html, /Travaux/);
  assert.match(html, /5 jours/);
  assert.match(html, /Voir le détail/);
  const closed = await render([closure], { status: "suspended" });
  assert.match(closed, /Cette salle est en lecture seule/);
  assert.doesNotMatch(closed, /Nouvelle fermeture/);
});

test("a custom role with the closure permission opens the page, others are refused", async () => {
  const custom = await render([], { role: "custom", customRole: { id: id(90), name: "Fermetures", permissions: ["closures.manage"] } });
  assert.match(custom, /Nouvelle fermeture/);
  const manager = await render([], { role: "manager" });
  assert.match(manager, /Votre rôle ne donne pas accès à la page Fermetures\./);
  assert.doesNotMatch(manager, /Nouvelle fermeture|<textarea/);
  const noPermission = await render([], { role: "custom", customRole: { id: id(90), name: "Accueil", permissions: ["members.read"] } });
  assert.match(noPermission, /Votre rôle ne donne pas accès à la page Fermetures\./);
});

test("a failed read keeps the error state", async () => {
  respond = () => Response.json({ code: "SERVICE_UNAVAILABLE" }, { status: 503 });
  const html = await renderDashboardFile("closures/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  assert.match(html, /Fermetures indisponibles/);
  assert.match(html, /Retour au tableau de bord/);
});
