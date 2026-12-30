import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
globalThis.__reminderStateAuth = { user: { id: id(10), email: "staff@example.test" }, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__reminderStateAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
const { parseReminderStateOutcome } = await import("../../_components/member-message/reminder-reads.ts");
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

const shown = { siteId: id(4), periodId: id(5), name: "Amina Idrissi", firstName: "Amina", memberCode: "124", phone: "+212612345678", date: "2026-12-02", amountMinor: "20000", ended: true };
const item = { ...shown, membershipId: id(2), memberId: id(3), memberNumber: "GT-000124", site: "Centre", plan: null, paymentState: "overdue" };
const request = { organizationId: id(1), membershipId: id(2), view: "unpaid", siteId: id(4), periodId: id(5), owed: true };
const send = (body) => POST(new Request("https://web.example.test/dashboard/deadlines/reminder-state", { method: "POST", body: JSON.stringify(body) }));

test("one member is one API read that gives only the shown fields and is never stored", async () => {
  respond = () => Response.json({ result: "current", item });
  const response = await send(request);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const answer = await response.json();
  assert.deepEqual(answer, { result: "current", item: shown });
  assert.deepEqual(parseReminderStateOutcome(answer), answer);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.ok(calls[0].url.pathname.endsWith(`/membership-deadlines/${id(2)}/reminder-state`));
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { view: "unpaid", siteId: id(4), owed: "true", periodId: id(5) });
  await send({ ...request, view: "renewal", periodId: null, owed: false });
  assert.deepEqual(Object.fromEntries(calls[1].url.searchParams), { view: "renewal", siteId: id(4), owed: "false" });
});

test("each skip reason passes through and an unknown one does not", async () => {
  for (const reason of ["paid", "renewed", "moved", "cancelled", "gone"]) {
    respond = () => Response.json({ result: "skipped", reason });
    const answer = await (await send(request)).json();
    assert.deepEqual(answer, { result: "skipped", reason });
    assert.deepEqual(parseReminderStateOutcome(answer), answer);
  }
  for (const answer of [{ result: "skipped", reason: "late" }, { result: "skipped" }, { result: "skipped", reason: "moved", siteId: id(6) }]) {
    respond = () => Response.json(answer);
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" });
  }
});

test("a refusal, another membership or an unexpected answer never carries member data", async () => {
  for (const [status, expected] of [
    [401, { result: "denied", reason: "session" }], [403, { result: "denied", reason: "access" }],
    [404, { result: "denied", reason: "access" }], [503, { result: "unavailable" }],
  ]) {
    respond = () => Response.json({ code: "REFUSED", item }, { status });
    assert.deepEqual(await (await send(request)).json(), expected, String(status));
  }
  for (const answer of [null, { result: "current" }, { result: "current", item: { ...item, membershipId: id(9) } }, { result: "current", item: { ...item, phone: 6 } }, { result: "current", item, extra: 1 }]) {
    respond = () => Response.json(answer);
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" });
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [
    null, {}, { ...request, owed: "true" }, { ...request, periodId: null }, { ...request, siteId: null }, { ...request, view: "all" },
    { ...request, membershipId: "../members" }, { ...request, phone: "+212612345678" },
  ]) assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  assert.equal(calls.length, 0);
});
