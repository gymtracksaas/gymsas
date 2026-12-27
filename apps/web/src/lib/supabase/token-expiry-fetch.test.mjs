import assert from "node:assert/strict";
import test from "node:test";
import { createServerClient } from "@supabase/ssr";

import { withSignedTokenExpiry } from "./token-expiry-fetch.ts";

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
  const fetcher = withSignedTokenExpiry(async () => Response.json(session(exp)));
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
    assert.equal(await withSignedTokenExpiry(async () => response)(`${URL_BASE}/auth/v1/token`), response);
  }
});

function clientWith(answer) {
  const jar = new Map();
  const calls = [];
  const client = createServerClient(URL_BASE, "publishable", {
    global: { fetch: withSignedTokenExpiry(async (input) => {
      calls.push(new URL(String(input)).searchParams.get("grant_type"));
      return answer(calls.length);
    }) },
    cookies: {
      getAll: () => [...jar].map(([name, value]) => ({ name, value })),
      setAll: (writes) => writes.forEach(({ name, value }) => value ? jar.set(name, value) : jar.delete(name)),
    },
  });
  return { client, calls, jar };
}

test("the Supabase client refreshes a capped token before it expires instead of failing", async () => {
  const { client, calls } = clientWith((call) => Response.json(session(now() + (call === 1 ? 60 : 1800))));
  await client.auth.signInWithPassword({ email: "owner@example.test", password: "password" });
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
  await client.auth.signInWithPassword({ email: "owner@example.test", password: "password" });
  assert.equal((await client.auth.getSession()).data.session.refresh_token, "refresh");
  t.mock.timers.setTime(Date.now() + 61_000);
  const { data, error } = await client.auth.getSession();
  assert.equal(data.session, null);
  assert.equal(error.status, 401);
  assert.deepEqual(calls, ["password", "refresh_token", "refresh_token"]);
  assert.deepEqual([...jar.keys()], []);
});
