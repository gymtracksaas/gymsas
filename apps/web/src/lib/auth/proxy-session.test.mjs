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
        source: `export const combineChunks = async () => null;
        export const stringFromBase64URL = (value) => value;
        export function createServerClient(url, key, { cookies }) {
          return { auth: { async getClaims() {
            cookies.setAll([{ name: "sb-session", value: "rotated-session",
              options: { path: "/", httpOnly: true, secure: true, sameSite: "lax" } }]);
            return { data: { claims: { sub: "owner-id" } } };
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
