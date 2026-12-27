import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
globalThis.__messageCheckAuth = { user: { id: id(10), email: "staff@example.test" }, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__messageCheckAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const realFetch = globalThis.fetch;
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), method: init.method, body: init.body });
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const check = { purpose: "receipt", phone: "+212612345678", paymentId: id(4), startDate: "2026-12-01", endDate: "2026-12-31" };
const send = (body) => POST(new Request("https://web.example.test/dashboard/deadlines/message-check", { method: "POST", body: JSON.stringify(body) }));
const request = { organizationId: id(1), membershipId: id(2), check };

test("one check makes one API request and is never stored", async () => {
  respond = () => Response.json({ result: "ready", phone: "+212612345678" });
  const response = await send(request);
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  assert.deepEqual(await response.json(), { result: "ready", phone: "+212612345678" });
  assert.equal(calls.length, 1);
  assert.equal(calls[0].method, "POST");
  assert.ok(calls[0].url.endsWith(`/membership-deadlines/${id(2)}/message-check`));
  assert.deepEqual(JSON.parse(calls[0].body), check);
});

test("a refusal carries no member data and a failure can be tried again", async () => {
  for (const [status, expected] of [
    [401, { result: "denied", reason: "session" }], [403, { result: "denied", reason: "access" }],
    [404, { result: "denied", reason: "access" }], [503, { result: "unavailable" }],
  ]) {
    respond = () => Response.json({ code: "REFUSED", phone: "+212612345678" }, { status });
    assert.deepEqual(await (await send(request)).json(), expected, String(status));
  }
  respond = () => Response.json({ result: "ready", phone: null });
  assert.deepEqual(await (await send(request)).json(), { result: "unavailable" });
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, { ...request, message: "Bonjour" }, { ...request, membershipId: "../members" }]) {
    assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  }
  assert.equal(calls.length, 0);
});
