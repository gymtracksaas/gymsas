import assert from "node:assert/strict";
import module from "node:module";
import test from "node:test";

const AUTH = "test:verified-ledger-auth";
let auth;
module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "./auth.ts" && context.parentURL?.endsWith("/server-api.ts")) return { url: AUTH, shortCircuit: true };
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === AUTH) return { format:"module", source:"export const getRequestAuth = () => globalThis.__readLedgerTestAuth();", shortCircuit:true };
    return nextLoad(url, context);
  },
});
globalThis.__readLedgerTestAuth = () => auth;
const { requestGymtrackPaymentLedger } = await import("./server-api.ts");
const organizationId = "00000000-0000-4000-8000-000000000001";
const owner = { id: "00000000-0000-4000-8000-000000000002", email: null };

async function fixture(resolve, run) {
  const previousFetch = globalThis.fetch;
  const previousBase = process.env.NEXT_PUBLIC_API_URL;
  auth = { user: owner, accessToken: "fixture-credential" };
  globalThis.fetch = resolve;
  process.env.NEXT_PUBLIC_API_URL = "https://ledger.example.test";
  try {
    await run();
  } finally {
    globalThis.fetch = previousFetch;
    if (previousBase === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousBase;
  }
}

test("ledger opens one authorized, no-store stream without asking for JSON workspace projection", async () => {
  const calls = [];
  await fixture(async (url, init) => {
    calls.push({url, init});
    return new Response('{"workspace":{}}\n{"ledger":{"items":[]}}\n', { headers: {"content-type":"application/x-ndjson"} });
  }, async () => {
    const result = await requestGymtrackPaymentLedger(organizationId, new URLSearchParams({view:"ledger"}));
    assert.equal(result.outcome, "stream");
    assert.deepEqual(result.user, owner);
    assert.match(await new Response(result.body).text(), /"ledger"/);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, "https://ledger.example.test/payments/ledger-stream?view=ledger");
    const headers = new Headers(calls[0].init.headers);
    assert.equal(headers.get("authorization"), "Bearer fixture-credential");
    assert.equal(headers.get("x-organization-id"), organizationId);
    assert.equal(headers.has("x-gymtrack-workspace"), false);
    assert.equal(calls[0].init.cache, "no-store");
  });
});

test("ledger rejects denied and malformed upstream responses without a second request", async () => {
  let calls = 0;
  await fixture(async () => {
    calls++;
    return calls === 1 ? Response.json({code:"FORBIDDEN"},{status:403}) : Response.json({items:[]});
  }, async () => {
    const query = new URLSearchParams({view:"ledger"});
    assert.deepEqual(await requestGymtrackPaymentLedger(organizationId, query), {outcome:"forbidden"});
    assert.deepEqual(await requestGymtrackPaymentLedger(organizationId, query), {outcome:"unavailable"});
    assert.deepEqual(await requestGymtrackPaymentLedger("invalid", query), {outcome:"forbidden"});
    auth = {user:null,accessToken:null};
    assert.deepEqual(await requestGymtrackPaymentLedger(organizationId, query), {outcome:"unauthenticated"});
    assert.equal(calls, 2);
  });
});
