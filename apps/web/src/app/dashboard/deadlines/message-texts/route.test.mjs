import assert from "node:assert/strict";
import module from "node:module";
import test, { after, beforeEach } from "node:test";

const CUSTOMER_API = new URL("../../../../lib/api/customer-api.ts", import.meta.url).href;
const API_LIBRARY = new URL("../../../../lib/api/", import.meta.url).href;
const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
globalThis.__messageTextsAuth = { user: { id: id(10), email: "staff@example.test" }, accessToken: "verified-token" };

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@/lib/api/customer-api") return { url: CUSTOMER_API, shortCircuit: true };
    if (specifier === "./auth.ts" && context.parentURL?.startsWith(API_LIBRARY)) {
      return { url: "data:text/javascript,export const getRequestAuth = async () => globalThis.__messageTextsAuth", shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
});

const { POST } = await import("./route.ts");
const { parseSavedTextsOutcome } = await import("../../_components/member-message/saved-texts.ts");
process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";

const realFetch = globalThis.fetch;
const calls = [];
let respond;
beforeEach(() => {
  calls.length = 0;
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: new URL(String(url)), method: init.method ?? "GET", organizationId: init.headers["x-organization-id"] });
    return respond();
  };
});
after(() => { globalThis.fetch = realFetch; });

const ending = { message: "ending", language: "darija", body: "Salam {prenom} 💪\nسلام", closing: null };
const receipt = { message: "receipt", language: "fr", body: "Bonjour {prenom}", closing: "À bientôt" };
const send = (body) => POST(new Request("https://web.example.test/dashboard/deadlines/message-texts", { method: "POST", body: JSON.stringify(body) }));

test("the texts of the gym are one API read, unchanged and never stored", async () => {
  respond = () => Response.json({ items: [ending, receipt] });
  const response = await send({ organizationId: id(1) });
  assert.equal(response.headers.get("Cache-Control"), "private, no-store");
  const answer = await response.json();
  assert.deepEqual(answer, { result: "ready", items: [ending, receipt] });
  assert.deepEqual(parseSavedTextsOutcome(answer), answer);
  assert.deepEqual(calls.map(({ url, method, organizationId }) => [method, url.pathname, url.search, organizationId]), [["GET", "/message-texts", "?include=closure", id(1)]]);
  respond = () => Response.json({ items: [] });
  assert.deepEqual(await (await send({ organizationId: id(1) })).json(), { result: "ready", items: [] });
});

test("a refusal or an unexpected answer never carries a text", async () => {
  for (const [status, expected] of [
    [401, { result: "denied", reason: "session" }], [403, { result: "denied", reason: "access" }], [503, { result: "unavailable" }],
  ]) {
    respond = () => Response.json({ code: "REFUSED", items: [ending] }, { status });
    assert.deepEqual(await (await send({ organizationId: id(1) })).json(), expected, String(status));
  }
  for (const answer of [
    null, {}, { items: null }, { items: [ending], extra: 1 }, { items: [ending, ending] }, { items: [{ ...ending, message: "insurance" }] },
    { items: [{ ...ending, language: "ar" }] }, { items: [{ ...ending, body: " " }] }, { items: [{ ...ending, closing: "Merci" }] },
    { items: [{ ...receipt, closing: "" }] }, { items: [{ ...ending, organizationId: id(1) }] }, { items: Array.from({ length: 16 }, () => ending) },
  ]) {
    respond = () => Response.json(answer);
    assert.deepEqual(await (await send({ organizationId: id(1) })).json(), { result: "unavailable" }, JSON.stringify(answer)?.slice(0, 90));
  }
});

test("an invalid request never reaches the API", async () => {
  for (const body of [null, {}, { organizationId: "../x" }, { organizationId: id(1), message: "ending" }]) {
    assert.deepEqual(await (await send(body)).json(), { result: "unavailable" });
  }
  assert.equal(calls.length, 0);
});
