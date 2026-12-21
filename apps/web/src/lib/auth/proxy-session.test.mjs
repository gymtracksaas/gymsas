import { AsyncLocalStorage } from "node:async_hooks";
import module, { createRequire } from "node:module";
import test, { after } from "node:test";
import assert from "node:assert/strict";

// Next normally installs this Node runtime global before loading server modules.
globalThis.AsyncLocalStorage = AsyncLocalStorage;

const require = createRequire(import.meta.url);
// Exercise the real proxy and Next cookies; replace only the Auth network edge.
const hooks = module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@supabase/ssr") {
      return { url: "test-stub:proxy-supabase", shortCircuit: true };
    }
    if (specifier === "next/server") {
      return nextResolve("next/server.js", context);
    }
    if (specifier.startsWith("@/")) {
      return nextResolve(new URL(`../../${specifier.slice(2)}.ts`, import.meta.url).href, context);
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:proxy-supabase") {
      return {
        format: "module", shortCircuit: true,
        source: `export function createServerClient(url, key, { cookies }) {
          return { auth: { async getClaims() {
            cookies.setAll([{ name: "sb-session", value: "rotated-session",
              options: { path: "/", httpOnly: true, secure: true, sameSite: "lax" } }]);
            return { data: { claims: globalThis.__proxyClaims ?? { sub: "owner-id" } } };
          }, async signOut() {
            cookies.setAll([{ name: "sb-session", value: "", options: { path: "/", maxAge: 0, httpOnly: true } }]);
            return { error: null };
          } } };
        }`,
      };
    }
    return nextLoad(url, context);
  },
});
const { default: proxy, config } = await import("../../proxy.ts");
const { buildSessionRedirect } = await import("./proxy-response.ts");
const { NextRequest, NextResponse } = require("next/server");
const { unstable_doesMiddlewareMatch } = require("next/dist/experimental/testing/server/middleware-testing-utils.js");
const { encodeSessionTimeout } = await import("./session-timeout.ts");
after(() => hooks.deregister());

test("signed-out action submissions navigate without reposting to login and retain cleared cookies", () => {
  for (const action of [false, true]) {
    const request = new NextRequest("https://gymtrack.example/dashboard/members?organization=old", {
      method: "POST", headers: action ? { "next-action": "fixture-action" } : {},
    });
    const session = NextResponse.next();
    session.cookies.set("sb-session", "", { maxAge: 0, httpOnly: true, path: "/" });
    session.headers.set("cache-control", "private, no-store");
    const response = buildSessionRedirect(request, session, "/login");
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), action ? null : "https://gymtrack.example/login");
    assert.equal(response.headers.get("x-action-redirect"), action ? "https://gymtrack.example/login;replace" : null);
    assert.equal(response.cookies.get("sb-session").maxAge, 0);
    assert.equal(response.headers.get("cache-control"), "private, no-store");
  }
});

test("first-site and invitation account URLs run the proxy and retain refreshed cookies for rendering and the browser", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://auth.stub.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";
  try {
    for (const path of ["/onboarding/first-site", "/onboarding/first-site?status=check", "/invite/account", "/invite/account/eligibility"]) {
      assert.equal(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: path }), true);
      const request = new NextRequest(`https://gymtrack.example${path}`, {
        headers: { cookie: "sb-session=expired-session" },
      });
      const response = await proxy(request);
      assert.equal(response.status, 200);
      assert.equal(response.headers.get("location"), null);
      assert.equal(request.cookies.get("sb-session").value, "rotated-session");
      assert.equal(response.headers.get("x-middleware-request-cookie"), "sb-session=rotated-session");
      assert.equal(response.headers.get("set-cookie"),
        "sb-session=rotated-session; Path=/; Secure; HttpOnly; SameSite=lax");
    }
    assert.equal(unstable_doesMiddlewareMatch({ config, nextConfig: {}, url: "/onboarding/first-site-other" }), false);
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = previousKey;
  }
});

test("an authenticated session receives a signed timeout cookie and an expired cookie signs out", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const previousSigningKey = process.env.GYMTRACK_SESSION_SIGNING_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://auth.stub.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";
  process.env.GYMTRACK_SESSION_SIGNING_KEY = "session-timeout-proxy-test-key-with-32-bytes";
  globalThis.__proxyClaims = { sub: "owner-id", session_id: "session-1" };
  try {
    const first = await proxy(new NextRequest("https://gymtrack.example/dashboard"));
    const marker = first.cookies.get("gymtrack-session-timeout");
    assert.ok(marker?.value);
    assert.equal(marker.httpOnly, true);
    assert.equal(marker.maxAge, 30 * 24 * 60 * 60);

    const expired = encodeSessionTimeout({ sessionId: "session-1", startedAt: Date.now() - 8 * 60 * 60 * 1000, lastActivityAt: Date.now() });
    const response = await proxy(new NextRequest("https://gymtrack.example/dashboard/members/abc?organization=one&site=two&q=private", {
      headers: { cookie: `gymtrack-session-timeout=${expired}; sb-session=valid` },
    }));
    assert.equal(response.headers.get("location"), "https://gymtrack.example/login");
    assert.equal(response.cookies.get("gymtrack-session-timeout").maxAge, 0);
    assert.equal(response.cookies.get("sb-session").maxAge, 0);
    const resume = response.cookies.get("gymtrack-session-return");
    assert.equal(resume.httpOnly, true);
    assert.equal(resume.maxAge, 600);
    assert.ok(!resume.value.includes("private"));
    const login = (value) => proxy(new NextRequest("https://gymtrack.example/dashboard?entry=login", {
      headers: { cookie: "gymtrack-session-return=" + encodeURIComponent(value) },
    }));

    const warning = await proxy(new NextRequest("https://gymtrack.example/login?reauth=1&resume=%2Fadmin%2Fapplications", {
      headers: { cookie: "gymtrack-session-timeout=" + expired },
    }));
    globalThis.__proxyClaims = { sub: "owner-id", session_id: "new-session" };
    const admin = await login(warning.cookies.get("gymtrack-session-return").value);
    assert.equal(admin.headers.get("location"), "https://gymtrack.example/admin/applications");
    const restored = await login(resume.value);
    assert.equal(restored.headers.get("location"), "https://gymtrack.example/dashboard/members/abc?organization=one&site=two");
    assert.equal(restored.cookies.get("gymtrack-session-return").value, "");
    assert.ok(restored.cookies.get("gymtrack-session-timeout")?.value);
    assert.equal((await login(resume.value.replace("abc", "def"))).status, 200);
    globalThis.__proxyClaims = { sub: "other", session_id: "another-session" };
    assert.equal((await login(resume.value)).status, 200);
  } finally {
    delete globalThis.__proxyClaims;
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = previousKey;
    if (previousSigningKey === undefined) delete process.env.GYMTRACK_SESSION_SIGNING_KEY;
    else process.env.GYMTRACK_SESSION_SIGNING_KEY = previousSigningKey;
  }
});

test("a modified timeout cookie is rejected instead of being silently reissued", async () => {
  const previousUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const previousKey = process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const previousSigningKey = process.env.GYMTRACK_SESSION_SIGNING_KEY;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://auth.stub.invalid";
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = "test-publishable-key";
  process.env.GYMTRACK_SESSION_SIGNING_KEY = "session-timeout-proxy-test-key-with-32-bytes";
  globalThis.__proxyClaims = { sub: "owner-id", session_id: "session-1" };
  try {
    const response = await proxy(new NextRequest("https://gymtrack.example/dashboard", {
      headers: { cookie: "gymtrack-session-timeout=forged; sb-session=valid" },
    }));
    assert.equal(response.headers.get("location"), "https://gymtrack.example/login");
    assert.equal(response.cookies.get("gymtrack-session-timeout").maxAge, 0);
  } finally {
    delete globalThis.__proxyClaims;
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    else process.env.NEXT_PUBLIC_SUPABASE_URL = previousUrl;
    if (previousKey === undefined) delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
    else process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = previousKey;
    if (previousSigningKey === undefined) delete process.env.GYMTRACK_SESSION_SIGNING_KEY;
    else process.env.GYMTRACK_SESSION_SIGNING_KEY = previousSigningKey;
  }
});
