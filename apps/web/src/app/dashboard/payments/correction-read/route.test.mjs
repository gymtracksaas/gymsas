import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "owner@example.test" };
globalThis.__correctionReadAuth = { user, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__correctionReadAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
const { parseCorrectionReadOutcome } = await import("../correction-contract.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const owner = {
  id: id(1), name: "Gym", role: "owner", status: "active", cashPinRequired: false, hasCashPin: false,
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }, { id: id(3), name: "New York", timezone: "America/New_York" }],
};
const answer = (payment = {}) => ({
  payment: {
    id: id(20), amountMinor: "35000", siteId: id(2), collectedSiteId: id(3), recordedBy: { email: "collector@example.test" },
    reversal: { reason: "Erreur", reversedAt: "2026-12-01T10:00:00.000Z" },
    cashReturn: { status: "pending", heldMinor: "35000", dueMinor: "35000", returned: null }, replacesPaymentId: null, replacedByPaymentId: null, ...payment,
  },
  effect: "membership_cancelled",
  terms: { planId: id(4), planName: "Mensuel", startDate: "2026-12-01", endDate: "2026-12-31", priceMinor: "35000" },
  replacement: { terms: "new", blocked: null, plans: [{ id: id(4), name: "Mensuel", price: "300.00", months: 1 }] },
  people: [{ staffMembershipId: id(5), name: null, role: "owner", self: true }],
});

const realFetch = globalThis.fetch;
const reads = [];
let organization;
let respond;
beforeEach(() => {
  reads.length = 0;
  organization = owner;
  respond = () => Response.json(answer());
  globalThis.fetch = async (url) => {
    const target = new URL(String(url));
    if (target.pathname.endsWith("/me/context")) return Response.json({ user, organizations: [organization], platformAdmin: false });
    reads.push(target.pathname);
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const send = async (body) => {
  const response = await POST(new Request("https://web.example.test/dashboard/payments/correction-read", { method: "POST", body: JSON.stringify(body) }));
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  return response.json();
};
const request = { organizationId: id(1), paymentId: id(20) };

test("one read returns the shown fields with the time zone of the collecting site", async () => {
  const outcome = await send(request);
  assert.equal(outcome.result, "ready");
  assert.equal(outcome.timeZone, "America/New_York");
  assert.doesNotMatch(JSON.stringify(outcome), /collector@example|recordedBy|collectedSiteId/);
  assert.deepEqual(parseCorrectionReadOutcome(outcome, id(20)), outcome);
  assert.equal(reads.length, 1);
  assert.ok(reads[0].endsWith(`/payments/${id(20)}/correction`));
});

test("a payment of an unknown site uses the time of Morocco", async () => {
  respond = () => Response.json(answer({ collectedSiteId: id(9) }));
  assert.equal((await send(request)).timeZone, "Africa/Casablanca");
});

test("a manager gets no data, even if the API answered", async () => {
  organization = { ...owner, role: "manager" };
  assert.deepEqual(await send(request), { result: "denied" });
});

test("a refusal or a failure carries no data", async () => {
  for (const [status, result] of [[401, "denied"], [403, "denied"], [404, "denied"], [500, "unavailable"], [503, "unavailable"]]) {
    respond = () => Response.json({ code: "REFUSED", ...answer() }, { status });
    assert.deepEqual(await send(request), { result }, String(status));
  }
});

test("another payment or an unreadable answer is never shown", async () => {
  for (const body of [answer({ id: id(21) }), { ...answer(), effect: "deleted" }, {}]) {
    respond = () => Response.json(body);
    assert.deepEqual(await send(request), { result: "unavailable" });
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, {}, { ...request, paymentId: "../me" }, { ...request, organizationId: 1 }]) {
    assert.deepEqual(await send(body), { result: "unavailable" });
  }
  assert.equal(reads.length, 0);
});
