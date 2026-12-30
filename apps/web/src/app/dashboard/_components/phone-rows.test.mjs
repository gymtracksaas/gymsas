import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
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
const viewer = {
  ...owner,
  role: "custom",
  customRole: { id: id(9), name: "Front desk", permissions: ["memberships.read", "members.read"] },
};

const deadline = (n, overrides) => ({
  membershipId: id(n), memberId: id(n + 200), siteId: id(2), amountMinor: null, periodId: id(n + 100), name: `Member ${n}`, memberCode: `${100 + n}`, memberNumber: `GT-00000${n}`,
  phone: null, site: "Centre", plan: "Mensuel", date: "2026-12-02", paymentState: "overdue", ...overrides,
});
const payment = (n, overrides) => ({
  id: id(n), membershipId: id(n + 100), memberCode: "124", siteId: id(2), collectedSiteId: id(2), amountMinor: `${n}0000`,
  receivedAt: "2026-12-22T09:05:12Z",
  recordedBy: { id: id(10), email: null, displayName: "Sara Demo", role: "owner", identified: true },
  reversal: null, ...overrides,
});

async function screen(file, organization, items, query = {}, total = undefined) {
  const requests = [];
  const workspace = { user, organization, organizationCount: 1, platformAdmin: false };
  globalThis.fetch = async (url) => {
    requests.push(new URL(String(url)).pathname);
    if (file.startsWith("payments")) {
      return new Response([{ workspace }, { ledger: { items, hasMore: false } }].map((frame) => `${JSON.stringify(frame)}\n`).join(""),
        { headers: { "content-type": "application/x-ndjson" } });
    }
    return Response.json({ data: { items, hasMore: false, unpaidTotal: total }, workspace }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", { searchParams: Promise.resolve({ organization: organization.id, ...query }) });
  assert.equal(requests.length, 1, "phone and desktop share one read");
  return html;
}

async function rows(...request) {
  const html = await screen(...request);
  assert.match(html, /<thead class="[^"]*max-sm:sr-only/);
  return html.split("<tr ").slice(1).map((part) => {
    const row = part.split("</tr>")[0];
    assert.doesNotMatch(row, /<td[^>]* role=/);
    return {
      name: row.match(/aria-label="([^"]*)"/)?.[1],
      role: row.match(/role="([^"]*)"/)?.[1],
      select: row.match(/<input[^>]*aria-label="([^"]*)"/)?.[1],
      text: row.split("<").map((piece) => piece.slice(piece.indexOf(">") + 1)).filter((piece) => piece.trim()).join(" | "),
    };
  });
}

const count = (text, label) => text.split(" | ").filter((part) => part === label).length;

test("Échéances renders each member once with a named row and the actions of the role", async () => {
  const items = [
    deadline(1, { phone: "+212600000001" }),
    deadline(2, { memberCode: undefined, periodId: null, plan: null, paymentState: "review" }),
    deadline(3, { paymentState: "paid" }),
  ];
  const [unpaid, review, paid, ...rest] = await rows("deadlines/page.tsx", owner, items);
  assert.deepEqual(rest, []);
  assert.deepEqual([unpaid.name, unpaid.role], ["Member 1 101", undefined]);
  assert.equal(unpaid.select, "Sélectionner Member 1 101");
  for (const part of ["Member 1", "101", "Centre", "Mensuel", "02/12/2026", "Non payé", "Encaisser", "Renouveler", "Rappel WhatsApp"]) {
    assert.equal(count(unpaid.text, part), 1, part);
  }
  assert.doesNotMatch(unpaid.text, /GT-/);
  assert.equal(review.name, "Member 2 GT-000002", "the previous API sends no code");
  assert.match(review.text, /Formule inconnue.*Règlement non enregistré.*Encaisser ou Non payé/);
  assert.equal(count(review.text, "Encaisser"), 0);
  assert.equal(count(review.text, "Rappel WhatsApp"), 1, "a member without a phone number keeps the reminder");
  assert.equal(count(unpaid.text, "Copier le message"), 0, "the message is copied from the popup");
  assert.equal(count(paid.text, "Payé"), 1);
  assert.equal(count(paid.text, "Voir le reçu"), 1);

  const [limited] = await rows("deadlines/page.tsx", viewer, items);
  assert.equal(limited.name, "Member 1 101");
  for (const action of ["Encaisser", "Renouveler", "Voir le reçu"]) assert.equal(count(limited.text, action), 0, action);
});

test("À encaisser shows who owes, how much and since when, with the total of the filter", async () => {
  const items = [
    deadline(1, { phone: "+212600000001", amountMinor: "20000", daysPast: 1 }),
    deadline(2, { amountMinor: "30000", daysPast: 0, paymentState: "unpaid" }),
  ];
  const query = { view: "unpaid", late: "1-7" };
  const total = { count: 60, amountMinor: "1200000" };
  const [late, today, ...rest] = await rows("deadlines/page.tsx", owner, items, query, total);
  assert.deepEqual(rest, []);
  for (const part of ["Member 1", "101", "+212600000001", "200,00\u00a0MAD", "1 jour de retard", "Encaisser", "Rappel WhatsApp"]) {
    assert.equal(count(late.text, part), 1, part);
  }
  assert.equal(count(today.text, "À payer aujourd’hui"), 1);
  const html = await screen("deadlines/page.tsx", owner, items, query, total);
  assert.match(html, /Total à encaisser.*12.000,00\u00a0MAD.*60 paiements/);
  assert.match(html, /<option value="1-7" selected="">1 à 7 jours/);
  assert.match(await screen("deadlines/page.tsx", owner, [], query, { count: 0, amountMinor: "0" }), /Rien à encaisser/);
  const emptied = await screen("deadlines/page.tsx", owner, [], { ...query, offset: "25" }, { count: 25, amountMinor: "500000" });
  assert.match(emptied, /Total à encaisser.*25 paiements.*Aucune ligne sur cette page.*Revenez à la page précédente/);
  assert.doesNotMatch(emptied, /Rien à encaisser/);
});

test("À renouveler never shows a total, and staff without periods do not see À encaisser", async () => {
  const ended = deadline(1, { amountMinor: null, daysPast: 4, ended: true, paymentState: "paid" });
  const html = await screen("deadlines/page.tsx", owner, [ended, deadline(2, { ended: false, paymentState: "paid" })], { view: "expired" });
  assert.match(html, /Expiré le.*Valable jusqu’au/);
  assert.match(html, /<option value="ended" selected="">Terminés/);
  assert.match(html, />À encaisser</);
  assert.doesNotMatch(html, /Total à encaisser|jours? de retard/);
  assert.doesNotMatch(await screen("deadlines/page.tsx", viewer, [ended]), />À encaisser</);
});

test("Caisse renders each payment once and offers no action on a cancelled payment", async () => {
  const [collected, cancelled, ...rest] = await rows("payments/page.tsx", owner, [
    payment(1),
    payment(2, { memberCode: null, reversal: { reason: "Montant saisi deux fois", reversedAt: "2026-12-22T10:00:00Z" } }),
  ]);
  assert.deepEqual(rest, []);
  assert.equal(collected.role, undefined);
  assert.match(collected.name, /^100,00\u00a0MAD · .*22\/12\/2026/);
  for (const part of ["100,00\u00a0MAD", "Membre ", "124", "Centre", "Sara Demo", "Encaissé", "Corriger", "Voir l’abonnement"]) {
    assert.equal(count(collected.text, part), 1, part);
  }
  assert.equal(count(cancelled.text, "Code non disponible"), 1);
  assert.equal(count(cancelled.text, "Membre "), 0);
  assert.match(cancelled.name, /^200,00\u00a0MAD · /);
  assert.match(cancelled.text, /Inversé.*Montant saisi deux fois/);
  for (const action of ["Corriger", "Voir l’abonnement"]) assert.equal(count(cancelled.text, action), 0, action);
});
