import test, { afterEach, mock } from "node:test";
import assert from "node:assert/strict";
import { channel } from "node:diagnostics_channel";

import { createServerClient } from "@supabase/ssr";

const { coalescedJwksFetch } = await import("./jwks-fetch.ts");

const encode = (value) => Buffer.from(typeof value === "string" ? value : JSON.stringify(value)).toString("base64url");
const realFetch = globalThis.fetch;
let project = 0;

afterEach(() => {
  globalThis.fetch = realFetch;
});

async function signingKey(kid) {
  const pair = await crypto.subtle.generateKey({ name: "ECDSA", namedCurve: "P-256" }, true, ["sign", "verify"]);
  const jwk = { ...(await crypto.subtle.exportKey("jwk", pair.publicKey)), kid, alg: "ES256", use: "sig", key_ops: ["verify"] };
  const sign = async (claims) => {
    const input = `${encode({ alg: "ES256", kid, typ: "JWT" })}.${encode(claims)}`;
    const signature = await crypto.subtle.sign({ name: "ECDSA", hash: "SHA-256" }, pair.privateKey, new TextEncoder().encode(input));
    return `${input}.${Buffer.from(signature).toString("base64url")}`;
  };
  return { jwk, sign };
}

function claims(sub, overrides = {}) {
  const now = Math.floor(Date.now() / 1000);
  return { sub, aud: "authenticated", role: "authenticated", iat: now, exp: now + 3600, ...overrides };
}

function network(answer) {
  const jwks = [];
  globalThis.fetch = async (input, init) => {
    const url = String(input instanceof Request ? input.url : input);
    if (!url.endsWith("/auth/v1/.well-known/jwks.json")) throw new Error(`unexpected request to ${url}`);
    jwks.push(url);
    return answer(jwks.length, init);
  };
  return jwks;
}

function client(url) {
  return createServerClient(url, "sb_publishable_test", {
    cookies: { getAll: () => [], setAll: () => undefined },
    global: { fetch: coalescedJwksFetch },
  });
}

const freshProject = () => `https://project-${++project}.supabase.test`;

test("concurrent cold-cache verifications in one process share one signing-key fetch per issuer", async () => {
  const key = await signingKey("key-1");
  const gate = Promise.withResolvers();
  const jwks = network(async () => {
    await gate.promise;
    return Response.json({ keys: [key.jwk] });
  });
  const events = [];
  const record = (message) => events.push(message);
  channel("gymtrack.web.auth").subscribe(record);
  try {
    const first = freshProject();
    const second = freshProject();
    const tokens = await Promise.all(["a", "b", "c", "d"].map((sub) => key.sign(claims(sub))));
    const verifications = [
      ...tokens.map((token) => client(first).auth.getClaims(token)),
      client(second).auth.getClaims(tokens[0]),
    ];
    await new Promise((resolve) => setImmediate(resolve));
    gate.resolve();
    const results = await Promise.all(verifications);
    assert.deepEqual(results.map(({ data }) => data?.claims.sub), ["a", "b", "c", "d", "a"]);
    assert.equal(jwks.filter((url) => url.startsWith(first)).length, 1);
    assert.equal(jwks.filter((url) => url.startsWith(second)).length, 1, "each trusted issuer keeps its own lookup");
    assert.equal(events.filter(({ shared }) => !shared).length, 2);
    assert.equal(events.filter(({ shared }) => shared).length, 3);
    for (const event of events) {
      assert.deepEqual(Object.keys(event).sort(), ["durationMs", "issuer", "outcome", "pid", "shared"]);
      assert.equal(JSON.stringify(event).includes(tokens[0].split(".")[1]), false, "telemetry carries no token or identity");
    }
  } finally {
    channel("gymtrack.web.auth").unsubscribe(record);
  }
});

test("a failed signing-key fetch is evicted and the next verification retries", async () => {
  const key = await signingKey("key-1");
  const jwks = network((attempt) => attempt === 1
    ? Response.json({ message: "unavailable" }, { status: 503 })
    : Response.json({ keys: [key.jwk] }));
  const url = freshProject();
  const token = await key.sign(claims("a"));
  const failed = await client(url).auth.getClaims(token);
  assert.equal(failed.data, null);
  assert.ok(failed.error);
  const retried = await client(url).auth.getClaims(token);
  assert.equal(retried.data?.claims.sub, "a");
  assert.equal(jwks.length, 2);
});

test("a rotated key is fetched again while expired and unknown-key tokens stay denied", async () => {
  const original = await signingKey("key-1");
  const rotated = await signingKey("key-2");
  const forged = await signingKey("key-1");
  const jwks = network((attempt) => Response.json({ keys: attempt === 1 ? [original.jwk] : [original.jwk, rotated.jwk] }));
  const url = freshProject();
  assert.equal((await client(url).auth.getClaims(await original.sign(claims("a")))).data?.claims.sub, "a");
  assert.equal((await client(url).auth.getClaims(await rotated.sign(claims("b")))).data?.claims.sub, "b");
  assert.equal(jwks.length, 2, "an unseen key id refreshes the issuer's keys once");
  const expired = await client(url).auth.getClaims(await original.sign(claims("a", { exp: Math.floor(Date.now() / 1000) - 60 })));
  assert.equal(expired.data, null);
  const wrongSignature = await client(url).auth.getClaims(await forged.sign(claims("a")));
  assert.equal(wrongSignature.data, null);
  const unknown = await client(url).auth.getClaims(await (await signingKey("key-3")).sign(claims("a")));
  assert.equal(unknown.data, null);
});

test("a hung signing-key fetch stops collecting new callers after the join window", async () => {
  mock.timers.enable({ apis: ["setTimeout"] });
  try {
    const hung = Promise.withResolvers();
    const jwks = network((attempt) => attempt === 1 ? hung.promise : Response.json({ keys: [] }));
    const url = `${freshProject()}/auth/v1/.well-known/jwks.json`;
    const first = coalescedJwksFetch(url);
    const joined = coalescedJwksFetch(url);
    assert.equal(jwks.length, 1);
    mock.timers.tick(5_000);
    assert.equal((await coalescedJwksFetch(url)).status, 200);
    assert.equal(jwks.length, 2, "a later miss starts its own lookup instead of waiting on the hung one");
    hung.resolve(Response.json({ keys: [] }));
    assert.deepEqual((await Promise.all([first, joined])).map(({ status }) => status), [200, 200]);
  } finally {
    mock.timers.reset();
  }
});

test("requests other than a plain signing-key read pass straight through", async () => {
  const seen = [];
  globalThis.fetch = async (input, init) => {
    seen.push([String(input), init?.method ?? "GET"]);
    return Response.json({ ok: true });
  };
  const controller = new AbortController();
  await Promise.all([
    coalescedJwksFetch("https://project.supabase.test/auth/v1/token?grant_type=refresh_token", { method: "POST" }),
    coalescedJwksFetch("https://project.supabase.test/auth/v1/.well-known/jwks.json", { signal: controller.signal }),
    coalescedJwksFetch("https://project.supabase.test/auth/v1/.well-known/jwks.json", { signal: controller.signal }),
  ]);
  assert.equal(seen.length, 3);
});
