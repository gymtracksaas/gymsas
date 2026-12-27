import assert from "node:assert/strict";
import module from "node:module";
import test, { after } from "node:test";
import { createBrowserClient, createServerClient } from "@supabase/ssr";

import { cookiesUnchanged, withSignedTokenExpiry } from "./token-expiry-fetch.ts";

const URL_BASE = "https://auth.example.test";
const encode = (value) => Buffer.from(JSON.stringify(value)).toString("base64url");
const token = (exp) => `${encode({ alg: "HS256", typ: "JWT" })}.${encode({ sub: "user-1", exp, note: ">>>???é" })}.c2ln`;
const now = () => Math.floor(Date.now() / 1000);
const session = (exp, reported = now() + 3600) => ({
  access_token: token(exp), token_type: "bearer", expires_in: 3600, expires_at: reported,
  refresh_token: "refresh", user: { id: "user-1" },
});

test("the reported expiry follows the signed token on session endpoints only", async () => {
  const exp = now() + 600;
  const fetcher = withSignedTokenExpiry(async () => Response.json(session(exp)), () => []);
  for (const path of ["token?grant_type=password", "token?grant_type=refresh_token", "verify", "signup"]) {
    const body = await (await fetcher(`${URL_BASE}/auth/v1/${path}`)).json();
    assert.equal(body.expires_at, exp, path);
    assert.ok(body.expires_in > 590 && body.expires_in <= 600, path);
    assert.equal(body.refresh_token, "refresh");
  }
  const other = await (await fetcher(`${URL_BASE}/auth/v1/user`)).json();
  assert.equal(other.expires_in, 3600);
});

test("failed, unreadable and already correct answers pass through unchanged", async () => {
  const exp = now() + 600;
  for (const response of [
    Response.json({ code: 401, msg: "Session expired" }, { status: 401 }),
    new Response("<html>", { status: 200 }),
    Response.json({ access_token: "opaque" }),
    Response.json(session(exp, exp)),
  ]) {
    assert.equal(await withSignedTokenExpiry(async () => response, () => [])(`${URL_BASE}/auth/v1/token`), response);
  }
});

function clientWith(answer, createClient = createServerClient) {
  const jar = new Map();
  const calls = [];
  const writes = [];
  const getAll = () => [...jar].map(([name, value]) => ({ name, value }));
  const open = () => createClient(URL_BASE, "publishable", {
    isSingleton: false,
    global: { fetch: withSignedTokenExpiry(async (input) => {
      calls.push(new URL(String(input)).searchParams.get("grant_type"));
      return answer(calls.length);
    }, getAll) },
    cookies: {
      getAll,
      setAll: (updates) => {
        if (cookiesUnchanged(getAll(), updates)) return;
        writes.push(updates.length);
        updates.forEach(({ name, value }) => value ? jar.set(name, value) : jar.delete(name));
      },
    },
  });
  return { client: open(), open, calls, writes, jar };
}

const signIn = (client) => client.auth.signInWithPassword({ email: "owner@example.test", password: "password" });
const rotated = (exp, call) => Response.json({ ...session(exp), refresh_token: `refresh-${call}` });
const surfaces = [
  ["one browser client", createBrowserClient, ({ client }) => client],
  ["a new server client per request", createServerClient, ({ open }) => open()],
];

for (const [surface, createClient, pick] of surfaces) {
  test(`${surface} reads a token capped at the session end without refreshing it each time`, async () => {
    const exp = now() + 60;
    const harness = clientWith((call) => rotated(exp, call), createClient);
    await signIn(harness.client);
    const signInWrites = harness.writes.length;
    for (let read = 0; read < 10; read += 1) {
      const { data, error } = await pick(harness).auth.getSession();
      assert.equal(error, null);
      assert.equal(data.session.expires_at, exp);
      assert.equal(data.session.access_token, token(exp));
    }
    assert.deepEqual(harness.calls, ["password"]);
    assert.equal(harness.writes.length, signInWrites, "a reused session writes no cookie");
  });

  test(`${surface} makes at most seven refreshes while the session end approaches`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const exp = now() + 3600;
    const harness = clientWith((call) => rotated(exp, call), createClient);
    await signIn(harness.client);
    for (let left = 85; left > 0; left -= 1) {
      t.mock.timers.setTime((exp - left) * 1000);
      for (let read = 0; read < 3; read += 1) {
        assert.equal((await pick(harness).auth.getSession()).data.session.expires_at, exp);
      }
    }
    assert.equal(harness.calls.filter((grant) => grant === "refresh_token").length, 7);
  });

  test(`${surface} picks up a renewed session before the capped token expires`, async (t) => {
    t.mock.timers.enable({ apis: ["Date"], now: 1_800_000_000_000 });
    const start = now();
    let sessionEnd = start + 60;
    const harness = clientWith((call) => rotated(Math.min(sessionEnd, now() + 3600), call), createClient);
    await signIn(harness.client);
    sessionEnd = start + 7200;
    let expiresAt = 0;
    for (let second = 1; second < 60; second += 1) {
      t.mock.timers.setTime((start + second) * 1000);
      expiresAt = (await pick(harness).auth.getSession()).data.session.expires_at;
      assert.ok(expiresAt > now());
      if (second === 30) assert.equal(expiresAt, now() + 3600);
    }
    assert.deepEqual(harness.calls, ["password", "refresh_token"]);
  });
}

test("a held token is reused only for the same refresh token and a truthful expiry", async () => {
  const exp = now() + 60;
  const refresh = async (stored, refreshToken = "refresh") => {
    let sent = 0;
    const fetcher = withSignedTokenExpiry(async () => {
      sent += 1;
      return Response.json({ code: "refused" }, { status: 400 });
    }, () => [{ name: "sb-auth-auth-token", value: typeof stored === "string" ? stored : JSON.stringify(stored) }]);
    await fetcher(`${URL_BASE}/auth/v1/token?grant_type=refresh_token`, { method: "POST", body: JSON.stringify({ refresh_token: refreshToken }) });
    return sent;
  };
  const held = { ...session(exp, exp), expires_in: 60 };
  assert.equal(await refresh(held), 0);
  assert.equal(await refresh(held, "another"), 1);
  assert.equal(await refresh({ ...held, expires_at: exp + 600 }), 1);
  assert.equal(await refresh({ ...held, expires_in: 3600 }), 1);
  assert.equal(await refresh({ ...session(now() - 1, now() - 1), expires_in: 60 }), 1);
  assert.equal(await refresh("base64-broken"), 1);
});

test("the proxy serves repeated page requests at the session end without refreshing or rewriting cookies", async (t) => {
  const hooks = module.registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === "next/server") return nextResolve("next/server.js", context);
      if (specifier.startsWith("@/")) return nextResolve(new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href, context);
      return nextResolve(specifier, context);
    },
  });
  after(() => hooks.deregister());
  const saved = { url: process.env.NEXT_PUBLIC_SUPABASE_URL, key: process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY };
  process.env.NEXT_PUBLIC_SUPABASE_URL = URL_BASE;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "publishable";
  t.after(() => {
    for (const [name, value] of [["NEXT_PUBLIC_SUPABASE_URL", saved.url], ["NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY", saved.key]]) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });
  const { default: proxy } = await import("../../proxy.ts");
  const { NextRequest } = await import("next/server.js");
  const exp = now() + 60;
  const harness = clientWith(() => Response.json(session(exp)));
  await signIn(harness.client);
  const requests = [];
  t.mock.method(globalThis, "fetch", async (input) => {
    const { pathname } = new URL(String(input));
    requests.push(pathname);
    return pathname.endsWith("/user") ? Response.json({ id: "user-1", aud: "authenticated" }) : rotated(exp, requests.length);
  });
  const cookie = [...harness.jar].map(([name, value]) => `${name}=${value}`).join("; ");
  for (let page = 0; page < 10; page += 1) {
    const response = await proxy(new NextRequest("https://gymtrack.example/dashboard", { headers: { cookie } }));
    assert.equal(response.status, 200);
    assert.equal(response.headers.get("set-cookie"), null);
  }
  assert.deepEqual(requests.filter((path) => path.endsWith("/token")), []);
});

test("the Supabase client refreshes a capped token before it expires instead of failing", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { client, calls } = clientWith((call) => Response.json(session(now() + (call === 1 ? 60 : 1800))));
  await signIn(client);
  t.mock.timers.setTime(Date.now() + 30_000);
  const { data, error } = await client.auth.getSession();
  assert.equal(error, null);
  assert.ok(data.session.expires_at > now() + 1700);
  assert.deepEqual(calls, ["password", "refresh_token"]);
});

test("a refresh refused by the token hook signs out only after the capped token has expired", async (t) => {
  t.mock.timers.enable({ apis: ["Date"], now: Date.now() });
  const { client, calls, jar } = clientWith((call) => call === 1
    ? Response.json(session(now() + 60))
    : Response.json({ code: 401, msg: "Session expired" }, { status: 401 }));
  await signIn(client);
  const signedInAt = Date.now();
  t.mock.timers.setTime(signedInAt + 31_000);
  assert.equal((await client.auth.getSession()).data.session.refresh_token, "refresh");
  t.mock.timers.setTime(signedInAt + 92_000);
  const { data, error } = await client.auth.getSession();
  assert.equal(data.session, null);
  assert.equal(error.status, 401);
  assert.deepEqual(calls, ["password", "refresh_token", "refresh_token"]);
  assert.deepEqual([...jar.keys()], []);
});
