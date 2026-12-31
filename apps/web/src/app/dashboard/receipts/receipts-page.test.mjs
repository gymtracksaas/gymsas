import assert from "node:assert/strict";
import test from "node:test";

import { renderDashboardFile, signInForPageRender } from "../../../../test-support/page-render.mjs";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
signInForPageRender(user);

const owner = { id: id(1), name: "Atlas Gym", role: "owner", status: "active", sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }], cashPinRequired: false, hasCashPin: false };
const custom = (permissions) => ({ ...owner, role: "custom", customRole: { id: id(9), name: "Accueil", permissions } });
const receipt = {
  receiptNumber: "100", paymentId: id(3), memberId: id(4), memberName: "Salma Idrissi", memberCode: "100", gymName: "Atlas Gym", siteName: "Centre",
  collectorName: "Karim", planName: "Mensuel", periodStart: "2026-12-01", periodEnd: "2026-12-31", membershipFree: false, membershipPaid: true,
  namesCopiedOn: null, amountMinor: "30000", recordedAt: "2026-12-30T12:00:00Z", receivedAt: "2026-12-30T12:00:00Z", timezone: "Africa/Casablanca",
  cancelledAt: null, replacementNumber: null, phone: null,
  lines: [{ kind: "membership", label: "Mensuel", quantity: 1, unitMinor: "30000", amountMinor: "30000", startsOn: null, endsOn: null }],
};

async function render(organization, query, items = [receipt], status = 200) {
  const calls = [];
  globalThis.fetch = async (input) => {
    const { pathname, search } = new URL(String(input));
    if (pathname === "/v1/me/context") return Response.json({ user, organizations: [organization], platformAdmin: false });
    calls.push(pathname + search);
    if (status !== 200) return Response.json({ error: { code: "UNAUTHENTICATED", message: "Sign in" } }, { status });
    return Response.json(pathname === "/receipts" ? { items, nextBefore: null } : { items: [], limit: 10, offset: 0, hasMore: false });
  };
  const html = await renderDashboardFile("receipts/page.tsx", "default", { searchParams: Promise.resolve({ organization: organization.id, ...query }) });
  return { html: html.replaceAll("<!-- -->", ""), calls };
}

test("a complete number shows the receipt and searches the members apart", async () => {
  const { html, calls } = await render(owner, { q: "100" });
  assert.deepEqual(calls.sort(), ["/members?q=100&limit=10&offset=0&include=search", "/receipts?number=100"]);
  assert.match(html, /Reçu d’encaissement n° 100/);
  assert.match(html, /Salma Idrissi/);
  assert.ok(html.indexOf("Reçu par numéro") < html.indexOf("Membres correspondants"));
});

test("a cancelled receipt starts with its state and links to its replacement", async () => {
  const { html } = await render(custom(["receipts.find"]), { number: "100" }, [{ ...receipt, cancelledAt: "2026-12-31T09:00:00Z", replacementNumber: "101" }]);
  assert.ok(html.indexOf("Annulé") > 0 && html.indexOf("Annulé") < html.indexOf("Reçu d’encaissement n° 100"));
  assert.match(html, /number=101/);
  assert.doesNotMatch(html, /Membres correspondants/);
});

test("part of a number finds nothing, and a name only searches members", async () => {
  const part = await render(owner, { q: "10" });
  assert.deepEqual(part.calls, ["/members?q=10&limit=10&offset=0&include=search"]);
  assert.match(part.html, /Aucun reçu trouvé/);
  const name = await render(owner, { q: "Salma" });
  assert.deepEqual(name.calls, ["/members?q=Salma&limit=10&offset=0&include=search"]);
  assert.doesNotMatch(name.html, /Aucun reçu trouvé/);
  assert.deepEqual((await render(owner, {})).calls, []);
});

test("a role without the right is refused before any receipt is read", async () => {
  const { html, calls } = await render(custom(["members.read", "payments.collect"]), { number: "100" });
  assert.match(html, /Accès refusé/);
  assert.deepEqual(calls, []);
});

test("a session that ends before the receipt is read goes to sign in", async () => {
  await assert.rejects(render(owner, { number: "100" }, [receipt], 401), (error) => /^NEXT_REDIRECT;.*\/login/.test(error.digest));
});
