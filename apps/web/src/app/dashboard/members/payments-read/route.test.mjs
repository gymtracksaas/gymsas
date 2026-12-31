import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
globalThis.__memberPaymentsAuth = { user, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__memberPaymentsAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
const { parseMemberPaymentsOutcome } = await import("../member-payments.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const owner = {
  id: id(1), name: "Gym", role: "owner", status: "active", cashPinRequired: false, hasCashPin: false,
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }, { id: id(3), name: "New York", timezone: "America/New_York" }],
};
const payment = (overrides = {}) => ({
  id: id(20), membershipPeriodId: id(21), membershipId: id(22), memberId: id(5), siteId: id(2), collectedSiteId: id(3),
  amountMinor: "30000", receivedAt: "2026-12-01T11:00:00Z", reversal: null, periodState: "paid",
  recordedBy: { id: id(30), email: "collector@example.test", displayName: "Collector", role: "manager" }, ...overrides,
});

const realFetch = globalThis.fetch;
const reads = [];
let organization;
let respond;
beforeEach(() => {
  reads.length = 0;
  organization = owner;
  respond = () => Response.json({ items: [payment()], limit: 25, offset: 0, hasMore: false });
  globalThis.fetch = async (url) => {
    const target = new URL(String(url));
    if (target.pathname.endsWith("/me/context")) return Response.json({ user, organizations: [organization], platformAdmin: false });
    reads.push(target);
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const send = (body) => POST(new Request("https://web.example.test/dashboard/members/payments-read", { method: "POST", body: JSON.stringify(body) }));
const request = { organizationId: id(1), memberId: id(5) };

test("one bounded read returns only the allowed fields with the time of the collecting site", async () => {
  respond = () => Response.json({ items: [payment({ receiptNumber: "104" }), payment({ id: id(23), reversal: { reason: "Erreur" } })], limit: 25, offset: 0, hasMore: true });
  const response = await send(request);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const body = await response.text();
  assert.doesNotMatch(body, /collector|Collector|recordedBy|Erreur|membershipId/);
  const answer = JSON.parse(body);
  assert.deepEqual(Object.keys(answer.payments[0]).sort(), ["amountMinor", "correction", "feesAmountMinor", "id", "insuranceAmountMinor", "periodId", "receiptNumber", "receivedAtText", "reversed"]);
  assert.match(answer.payments[0].receivedAtText, /01\/12\/2026.*06:00:00/);
  assert.deepEqual(answer.payments.map(({ receiptNumber }) => receiptNumber), ["104", null]);
  assert.deepEqual(answer.payments.map(({ reversed }) => reversed), [false, true]);
  assert.equal(answer.hasMore, true);
  assert.deepEqual(parseMemberPaymentsOutcome(answer), answer);
  assert.equal(reads.length, 1);
  assert.ok(reads[0].pathname.endsWith("/payments"));
  assert.deepEqual(Object.fromEntries(reads[0].searchParams), { memberId: id(5), limit: "25" });
});

test("insurance paid alone stays in the list without a period", async () => {
  const alone = payment({ id: id(25), membershipPeriodId: null, membershipId: null, amountMinor: "10000", insuranceAmountMinor: "10000" });
  respond = () => Response.json({ items: [payment({ insuranceAmountMinor: "10000" }), alone], limit: 25, offset: 0, hasMore: false });
  const answer = await (await send(request)).json();
  assert.deepEqual(answer.payments.map((entry) => [entry.periodId, entry.insuranceAmountMinor]), [[id(21), "10000"], [null, "10000"]]);
  assert.deepEqual(parseMemberPaymentsOutcome(answer), answer);
});

test("fees paid alone or with a membership reach the profile as one amount", async () => {
  const fees = [{ id: id(31), name: "Casier", quantity: 2, unitMinor: "3000", amountMinor: "6000" }, { id: id(32), name: "Carte", quantity: 1, unitMinor: "2000", amountMinor: "2000" }];
  const alone = payment({ id: id(25), membershipPeriodId: null, membershipId: null, amountMinor: "8000", fees });
  respond = () => Response.json({ items: [payment({ fees }), alone, payment({ id: id(26) })], limit: 25, offset: 0, hasMore: false });
  const answer = await (await send(request)).json();
  assert.deepEqual(answer.payments.map((entry) => [entry.periodId, entry.feesAmountMinor]), [[id(21), "8000"], [null, "8000"], [id(21), null]]);
  assert.deepEqual(parseMemberPaymentsOutcome(answer), answer);
});

test("the correction marks of a payment reach the profile, and an older API has none", async () => {
  const correction = { replacesPaymentId: null, replacedByPaymentId: id(24), cashDueMinor: "5000", cashReturnTracked: true };
  respond = () => Response.json({ items: [payment({ correction }), payment({ id: id(23) })], limit: 25, offset: 0, hasMore: false });
  const answer = await (await send(request)).json();
  assert.deepEqual(answer.payments.map((entry) => entry.correction), [correction, null]);
  assert.deepEqual(parseMemberPaymentsOutcome(answer), answer);
});

test("a role without the right gets no payment, even if the API answered", async () => {
  organization = { ...owner, role: "custom", customRole: { id: id(9), name: "Caisse", permissions: ["members.read", "periods.read", "payments.collect"] } };
  assert.deepEqual(await (await send(request)).json(), { result: "denied", reason: "access" });
});

test("a refusal or a failure carries no data", async () => {
  for (const [status, expected] of [
    [401, { result: "denied", reason: "session" }], [403, { result: "denied", reason: "access" }],
    [404, { result: "denied", reason: "access" }], [503, { result: "unavailable" }],
  ]) {
    respond = () => Response.json({ code: "REFUSED", items: [payment()] }, { status });
    assert.deepEqual(await (await send(request)).json(), expected, String(status));
  }
});

test("a payment of another member or an unreadable answer is never shown", async () => {
  for (const item of [payment({ memberId: id(6) }), payment({ amountMinor: "300.00" }), payment({ receivedAt: "yesterday" })]) {
    respond = () => Response.json({ items: [item], limit: 25, offset: 0, hasMore: false });
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" });
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, {}, { ...request, memberId: "../me" }, { ...request, organizationId: 1 }]) {
    assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  }
  assert.equal(reads.length, 0);
});

test("a payment collected at a hidden site keeps the time of that site", async () => {
  organization = { ...owner, sites: owner.sites.slice(0, 1) };
  respond = () => Response.json({ items: [payment({ receiptDetails: { siteName: "New York", timezone: "America/New_York" } })], limit: 25, offset: 0, hasMore: false });
  const answer = await (await send(request)).json();
  assert.match(answer.payments[0].receivedAtText, /01\/12\/2026.*06:00:00/);
  assert.doesNotMatch(JSON.stringify(answer), /receiptDetails|New York/);
});
