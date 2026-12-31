import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
signInForPageRender(user);

const owner = {
  id: id(1),
  name: "Atlas Gym",
  role: "owner",
  status: "active",
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }],
  cashPinRequired: false,
  hasCashPin: false,
};
const custom = (permissions, overrides = {}) => ({
  ...owner,
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions },
  ...overrides,
});
const cashier = custom(["members.read", "members.create", "memberships.read", "memberships.create", "plans.read", "periods.read", "periods.generate", "payments.collect"]);
const bucket = { count: 1, netAmountMinor: "30000", reversedCount: 0, reversedAmountMinor: "0" };
const empty = { items: [], hasMore: false };

const lateRow = (n, overrides = {}) => ({
  membershipId: id(70), memberId: id(72), siteId: id(2), amountMinor: "30000", periodId: id(80 + n), name: "Late Member", memberCode: "124", memberNumber: "GT-000123", phone: "+212600000001",
  site: "Centre", plan: "Quarterly", date: `2026-11-${10 + n}`, paymentState: "overdue", ...overrides,
});

async function dashboard(organization, workspace = {}, overdue = empty, setupChecklist, today = bucket) {
  const paths = [];
  globalThis.fetch = async (url) => {
    paths.push(new URL(String(url)).pathname);
    return new Response([
      { workspace: { user, organization, organizationCount: 1, platformAdmin: false, ...workspace } },
      ...(setupChecklist === undefined ? [] : [{ setupChecklist }]),
      { upcoming: empty },
      { expired: empty },
      { overdue },
      { summary: { currency: "MAD", today, week: bucket, month: bucket, sites: [], assistants: [] } },
    ].map((section) => JSON.stringify(section) + "\n").join(""), { headers: { "content-type": "application/x-ndjson" } });
  };
  const html = await renderDashboardFile("page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  return { html, paths };
}

function shortcuts(html) {
  const nav = html.match(/<nav aria-label="Accès rapide"[^>]*>(.*?)<\/nav>/)?.[1] ?? "";
  return [...nav.matchAll(/href="\/dashboard\/([a-z]+)\?organization=/g)].map((match) => match[1]);
}

function assertOrder(html, landmarks) {
  let previous = -1;
  for (const landmark of landmarks) {
    const position = html.indexOf(landmark);
    assert.ok(position > previous, `${landmark} is out of order`);
    assert.equal(html.indexOf(landmark, position + 1), -1, `${landmark} is repeated`);
    previous = position;
  }
}

test("an Owner starts with the registration and ends with the account details, in one request", async () => {
  const { html, paths } = await dashboard(owner, { organizationCount: 2 });
  assertOrder(html, [
    'id="dashboard-heading"', "Nouveau membre et encaissement", 'id="cash-overview-heading"', 'id="overdue-deadlines-heading"', 'id="expiring-deadlines-heading"',
    'id="expired-deadlines-heading"', 'id="cash-details-heading"', 'aria-label="Accès rapide"', "<details", 'id="sites-heading"',
    'id="role-heading"', 'id="lifecycle-heading"', 'id="access-heading"', 'href="/select-organization"',
  ]);
  assert.deepEqual(shortcuts(html), ["members", "memberships", "plans", "staff", "roles"]);
  assert.match(html, new RegExp(`<nav aria-label="Accès rapide".*?href="/dashboard/members\\?organization=${owner.id}".*?</nav>`));
  assert.match(html, /Africa\/Casablanca/);
  assert.match(html, /staff@example\.test/);
  assert.deepEqual(paths, ["/dashboard-overview"]);
});

test("a new gym shows the setup checklist with zero steps done and opens gym details first", async () => {
  const checklist = { steps: { gym: false, plan: false, member: false, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false }, skippedSteps: [] };
  const { html, paths } = await dashboard(owner, {}, empty, checklist);
  assert.match(html, /id="setup-checklist-heading"/);
  assert.match(html, /Bien démarrer votre salle/);
  assert.match(html, /0 sur 9 étapes terminées/);
  assert.match(html, />Français</);
  assert.match(html, />Darija</);
  const gym = html.indexOf(`href="/dashboard/gym?organization=${owner.id}"`);
  const plans = html.indexOf(`href="/dashboard/plans?organization=${owner.id}"`);
  assert.ok(gym >= 0 && plans > gym, "the gym details step is the first action");
  assert.match(html, /Ignorer cette étape/);
  assert.deepEqual(paths, ["/dashboard-overview"]);
});

test("a skipped optional step stays out of the remaining setup count and can be shown again", async () => {
  const checklist = {
    steps: { gym: true, plan: true, member: false, staff: false, offers: false, insurance: false, fees: false, schedule: false, payment: false },
    skippedSteps: ["staff", "offers", "insurance", "fees", "schedule"],
  };
  const { html } = await dashboard(owner, {}, empty, checklist);
  assert.match(html, /2 sur 4 étapes terminées/);
  assert.equal(html.match(/Étape facultative ignorée\./g)?.length, 5);
  assert.equal(html.match(/Réafficher l’étape/g)?.length, 5);
  assert.doesNotMatch(html, /Ignorer cette étape/);
  const list = html.match(/<section aria-labelledby="setup-checklist-heading".*?<\/section>/)?.[0] ?? "";
  assert.match(list, /Équipe et rôles/);
  assert.doesNotMatch(list, /\/dashboard\/(?:staff|promotions|fees)\?organization=/);

  const { html: open } = await dashboard(owner, {}, empty, { ...checklist, skippedSteps: ["staff"] });
  assert.match(open, /2 sur 8 étapes terminées/);
  assert.match(open, new RegExp(`/dashboard/promotions\\?organization=${owner.id}`));
});

test("a cashier without a cash code reads the message above the lists", async () => {
  const { html } = await dashboard({ ...cashier, cashPinRequired: true });
  assertOrder(html, ["Nouveau membre et encaissement", 'id="cash-setup-heading"', 'id="overdue-deadlines-heading"', 'id="expiring-deadlines-heading"']);
  assert.deepEqual(shortcuts(html), ["members", "memberships", "plans"]);
  assert.doesNotMatch(html, /id="cash-(?:overview|details)-heading"/);
});

test("a suspended gym shows its status first and offers no registration", async () => {
  const { html } = await dashboard({ ...owner, status: "suspended" });
  assertOrder(html, ['id="dashboard-heading"', 'id="workspace-state-heading"', "<details"]);
  assert.doesNotMatch(html, /Nouveau membre et encaissement/);
});

test("a suspended Owner sees the suspension panel with export, subscription and contact links", async () => {
  const { html } = await dashboard({ ...owner, status: "suspended" });
  const section = html.match(/<section aria-labelledby="workspace-state-heading".*?<\/section>/)?.[0] ?? "";
  assert.match(section, /Votre salle est suspendue/);
  assert.match(section, /Les inscriptions, les paiements et les modifications sont arrêtés\. Vos membres, vos paiements et votre historique restent visibles\. Rien n’a été supprimé\./);
  assert.match(section, new RegExp(`href="/dashboard/gym\\?organization=${owner.id}#gym-export"`));
  assert.match(section, /Télécharger mes données/);
  assert.match(section, new RegExp(`href="/dashboard/subscription\\?organization=${owner.id}"`));
  assert.match(section, /Voir mon abonnement/);
  assert.match(section, /Contactez l’équipe GymTrack\./);
  assert.doesNotMatch(section, /Impayé|Motif privé/);
});

test("suspended staff see only the short read-only message, without reason or links", async () => {
  const { html } = await dashboard({ ...custom(["members.read"], { status: "suspended" }) });
  const section = html.match(/<section aria-labelledby="workspace-state-heading".*?<\/section>/)?.[0] ?? "";
  assert.match(section, /Espace en lecture seule/);
  assert.match(section, /Cette salle est en lecture seule pour le moment\. Rien ne peut être enregistré\. Parlez-en au propriétaire de la salle\./);
  assert.doesNotMatch(section, /Télécharger mes données|Voir mon abonnement|Contacter GymTrack|Contactez l’équipe GymTrack/);
  assert.doesNotMatch(section, /Impayé|Motif privé/);
});

test("a role that only reads cash totals gets the totals and the access details, with no shortcuts", async () => {
  const { html } = await dashboard(custom(["payments.summary.read"]));
  assertOrder(html, ['id="dashboard-heading"', 'id="cash-overview-heading"', 'id="cash-details-heading"', "<details"]);
  assert.doesNotMatch(html, /Accès rapide|Nouveau membre et encaissement|deadlines-heading/);
});

test("a role with one page gets one shortcut", async () => {
  assert.deepEqual(shortcuts((await dashboard(custom(["plans.read"]))).html), ["plans"]);
});

test("the access details open when there is nothing else to show", async () => {
  const tiles = (html) => html.match(/<nav aria-label="Accès rapide"[^>]*>/)?.[0] ?? "";
  const accessOpen = (html) => /<details[^>]*\sopen=""/.test(html);
  const coach = (await dashboard(custom(["members.read"]))).html;
  assert.equal(accessOpen(coach), true);
  assert.doesNotMatch(coach, /Votre rôle n’ouvre encore aucune page/);
  assert.equal(accessOpen((await dashboard(owner)).html), false);
  assert.equal(accessOpen((await dashboard(cashier)).html), false);
  const noPages = (await dashboard(custom([]))).html;
  assert.equal(tiles(noPages), "");
  assert.match(noPages, /Votre rôle n’ouvre encore aucune page/);
});

const overdueSection = (html) => html.match(/<section aria-labelledby="overdue-deadlines-heading".*?<\/section>/)?.[0];

test("the overdue list shows one card per unpaid period with its due date and opens the same list in Échéances", async () => {
  const { html, paths } = await dashboard(owner, {}, { items: [lateRow(1), lateRow(2, { memberCode: undefined })], hasMore: true });
  const section = overdueSection(html);
  assert.equal(section.match(/<li/g).length, 2);
  assert.ok(section.indexOf('dateTime="2026-11-11"') < section.indexOf('dateTime="2026-11-12"'));
  assert.match(section, /Paiement dû le/);
  assert.match(section, /Late Member/);
  assert.match(section.replaceAll("<!-- -->", ""), />124 · Centre · Quarterly · Non payé/);
  assert.match(section.replaceAll("<!-- -->", ""), />GT-000123 · Centre · Quarterly · Non payé/, "the previous API sends no code");
  assert.match(section, new RegExp(`aria-label="Voir tout : à encaisser"[^>]*href="/dashboard/deadlines\\?organization=${owner.id}&amp;view=unpaid"`));
  assert.match(section, new RegExp(`href="/dashboard/memberships/${id(70)}\\?organization=${owner.id}"`));
  assert.doesNotMatch(section, /Renouveler|Encaisser/);
  assert.deepEqual(paths, ["/dashboard-overview"]);
});

test("the overdue list says when nobody is late and when it cannot load, without hiding the other lists", async () => {
  assert.match(overdueSection((await dashboard(owner)).html), /Aucun paiement en retard\./);
  const { html } = await dashboard(owner, {}, null);
  assert.match(overdueSection(html), /Cette liste est temporairement indisponible/);
  assert.doesNotMatch(overdueSection(html), /Aucun paiement en retard/);
  assert.match(html, /Aucun abonnement n’expire dans les 7 prochains jours/);
  assert.match(html, /id="cash-overview-heading"/);
});

test("a payment cancelled on a later day shows as a minus today", async () => {
  const today = { count: 0, netAmountMinor: "0", signedNetAmountMinor: "-35000", reversedCount: 1, reversedAmountMinor: "35000" };
  const { html } = await dashboard(owner, {}, empty, undefined, today);
  const minus = html.split("\u2212350,00\u00a0MAD").length - 1;
  assert.equal(minus, 2, "the card of the day and the total of the day");
  assert.match(html, /Inversé\s:\s(?:<!-- -->)?350,00\u00a0MAD/);
});

test("a role without billing periods has no overdue section, even if the response carried one", async () => {
  const { html } = await dashboard(custom(["members.read", "memberships.read"]), {}, { items: [lateRow(1)], hasMore: false });
  assert.match(html, /id="expiring-deadlines-heading"/);
  assert.doesNotMatch(html, /overdue-deadlines-heading|À encaisser en retard|Late Member/);
});
