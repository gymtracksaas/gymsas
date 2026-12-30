import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
globalThis.__reminderQueueAuth = { user: { id: id(10), email: "staff@example.test" }, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__reminderQueueAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
const { parseReminderQueueOutcome } = await import("../../_components/member-message/reminder-reads.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const realFetch = globalThis.fetch;
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: new URL(String(url)), method: init.method ?? "GET" });
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const person = { membershipId: id(2), memberId: id(3), siteId: id(4), periodId: null, name: "Amina", phone: null, amountMinor: "20000" };
const request = { organizationId: id(1), view: "unpaid", siteId: id(4), late: null, ends: null };
const send = (body) => POST(new Request("https://web.example.test/dashboard/deadlines/reminder-queue", { method: "POST", body: JSON.stringify(body) }));

test("the whole list is one API read and is never stored", async () => {
  respond = () => Response.json({ items: [person], hasMore: true });
  const response = await send(request);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const answer = await response.json();
  assert.deepEqual(answer, { result: "ready", items: [person], hasMore: true });
  assert.deepEqual(parseReminderQueueOutcome(answer), answer);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.ok(calls[0].url.pathname.endsWith("/membership-deadlines/reminder-queue"));
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { view: "unpaid", siteId: id(4) });
  await send({ ...request, siteId: null, late: "8-30" });
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { view: "unpaid", late: "8-30" });
  await send({ ...request, view: "renewal", siteId: null, ends: "soon" });
  assert.deepEqual(Object.fromEntries(calls[2].url.searchParams), { view: "renewal", ends: "soon" });
});

test("a refusal or an unexpected answer never carries people", async () => {
  for (const [status, expected] of [
    [401, { result: "denied", reason: "session" }], [403, { result: "denied", reason: "access" }], [503, { result: "unavailable" }],
  ]) {
    respond = () => Response.json({ code: "REFUSED", items: [person] }, { status });
    assert.deepEqual(await (await send(request)).json(), expected, String(status));
  }
  for (const answer of [
    { items: [person] }, { items: [{ ...person, email: "a@example.test" }], hasMore: false }, { items: [{ ...person, memberId: "x" }], hasMore: false },
    { items: [person], hasMore: false, total: 1 }, { items: Array(501).fill(person), hasMore: true }, null,
  ]) {
    respond = () => Response.json(answer);
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" });
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, {}, { ...request, view: "all" }, { ...request, late: "9" }, { ...request, ends: "late" }, { ...request, siteId: "x" }, { ...request, offset: 25 }, { ...request, organizationId: "../me" }]) {
    assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  }
  assert.equal(calls.length, 0);
});
