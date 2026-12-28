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

async function rows(file, organization, items) {
  const requests = [];
  const workspace = { user, organization, organizationCount: 1, platformAdmin: false };
  globalThis.fetch = async (url) => {
    requests.push(new URL(String(url)).pathname);
    if (file.startsWith("payments")) {
      return new Response([{ workspace }, { ledger: { items, hasMore: false } }].map((frame) => `${JSON.stringify(frame)}\n`).join(""),
        { headers: { "content-type": "application/x-ndjson" } });
    }
    return Response.json({ data: { items, hasMore: false }, workspace }, { headers: { "x-gymtrack-workspace": "selected" } });
  };
  const html = await renderDashboardFile(file, "default", { searchParams: Promise.resolve({ organization: organization.id }) });
  assert.equal(requests.length, 1, "phone and desktop share one read");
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
