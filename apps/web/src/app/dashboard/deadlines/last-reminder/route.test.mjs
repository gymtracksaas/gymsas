import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const user = { id: id(10), email: "staff@example.test" };
globalThis.__lastReminderAuth = { user, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__lastReminderAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const organization = {
  id: id(1), name: "Gym", role: "owner", status: "active", cashPinRequired: false, hasCashPin: false,
  sites: [{ id: id(2), name: "Centre", timezone: "Africa/Casablanca" }, { id: id(3), name: "New York", timezone: "America/New_York" }],
};
const lastReminder = { id: id(20), kind: "overdue", language: "fr", subjectDate: "2026-12-01", sentAt: "2020-01-05T03:30:00Z", sentByName: "Hamza" };
const answered = (data) => Response.json(
  { data, workspace: { user, organization, organizationCount: 1, platformAdmin: false } },
  { headers: { "x-gymtrack-workspace": "selected" } },
);

const realFetch = globalThis.fetch;
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: new URL(String(url)), method: init.method ?? "GET", body: init.body });
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const request = { organizationId: id(1), memberId: id(5), siteId: id(3), kind: "overdue" };
const send = (body) => POST(new Request("https://web.example.test/dashboard/deadlines/last-reminder", { method: "POST", body: JSON.stringify(body) }));

test("one read gives a text in the time of the site and only that text", async () => {
  respond = () => answered({ lastReminder });
  const response = await send(request);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), {
    result: "ready",
    warning: "Rappel envoyé par Hamza le 04/01/2020 à 22:30 pour le paiement du 01/12/2026. Vous pouvez continuer.",
  });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "GET");
  assert.ok(calls[0].url.pathname.endsWith(`/members/${id(5)}/last-reminder`));
  assert.deepEqual(Object.fromEntries(calls[0].url.searchParams), { kind: "overdue" });
  assert.equal(calls[0].body, undefined);
});

test("no recent reminder gives no warning", async () => {
  respond = () => answered({ lastReminder: null });
  assert.deepEqual(await (await send(request)).json(), { result: "ready", warning: null });
});

test("a refusal, a failure or an unexpected answer never carries data", async () => {
  for (const status of [401, 403, 404, 503]) {
    respond = () => Response.json({ code: "REFUSED", lastReminder }, { status });
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" }, String(status));
  }
  for (const data of [
    {}, null, { lastReminder, phone: "+212612345678" }, { lastReminder: { ...lastReminder, kind: "expired" } },
    { lastReminder: { ...lastReminder, sentByEmail: "staff@example.test" } }, { lastReminder: { ...lastReminder, sentAt: "yesterday" } },
    { lastReminder: { ...lastReminder, subjectDate: "2026-02-31" } },
  ]) {
    respond = () => answered(data);
    assert.deepEqual(await (await send(request)).json(), { result: "unavailable" }, JSON.stringify(data));
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, {}, { ...request, phone: "+212612345678" }, { ...request, memberId: "../me" }, { ...request, kind: "receipt" }, { ...request, siteId: null }]) {
    assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  }
  assert.equal(calls.length, 0);
});
