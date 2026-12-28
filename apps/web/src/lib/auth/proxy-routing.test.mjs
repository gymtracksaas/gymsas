import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import {
  decideProxyRoute,
  isProtectedPath,
  isTransientProxyAuthError,
  planProxyRedirect,
  PROXY_MATCHER,
  PROXY_PASSTHROUGH_ROUTES,
  PROTECTED_PREFIXES,
  PUBLIC_AUTH_ROUTES,
} from "./proxy-routing.ts";

test("/start is protected alongside the existing role-shell pages", () => {
  assert.deepEqual([...PROTECTED_PREFIXES], [
    "/start",
    "/dashboard",
    // Added by the GYM-32 integration so Admin pages get the same Supabase
    // session refresh as the role shell. The Platform Admin check itself is not
    // a proxy concern.
    "/admin",
    "/select-organization",
    "/no-access",
    "/no-sites",
    "/onboarding/first-site",
  ]);
  for (const prefix of PROTECTED_PREFIXES) {
    assert.equal(isProtectedPath(prefix), true, prefix);
    assert.equal(isProtectedPath(`${prefix}/nested`), true, prefix);
    assert.equal(isProtectedPath(`${prefix}-other`), false, prefix);
  }
  assert.equal(isProtectedPath("/startover"), false);
  assert.equal(isProtectedPath("/login"), false);
  assert.equal(isProtectedPath("/signup"), false);
  assert.equal(isProtectedPath("/invite"), false);
  assert.equal(isProtectedPath("/auth/callback"), false);
});

test("first-site setup requires authentication without matching neighboring routes", () => {
  assert.deepEqual(decideProxyRoute({ pathname: "/onboarding/first-site", authenticated: false }),
    { kind: "redirect", pathname: "/login" });
  assert.deepEqual(decideProxyRoute({ pathname: "/onboarding/first-site", authenticated: true }),
    { kind: "pass" });
  assert.equal(isProtectedPath("/onboarding/first-site-other"), false);
  assert.equal(isProtectedPath("/onboarding"), false);
});

test("the auth-flow routes stay public so /invite is reachable unauthenticated", () => {
  assert.deepEqual(
    [...PUBLIC_AUTH_ROUTES],
    ["/login", "/signup", "/auth/callback", "/invite", "/forgot-password", "/reset-password"],
  );
  for (const route of PUBLIC_AUTH_ROUTES) {
    assert.equal(isProtectedPath(route), false, `${route} must remain public`);
  }
});

test("the matcher covers /start plus the public auth-flow routes", () => {
  for (const entry of ["/start/:path*", "/login", "/signup", "/auth/callback", "/invite/:path*"]) {
    assert.equal(PROXY_MATCHER.includes(entry), true, entry);
  }
  // Matcher values must be literal constants so Next.js can analyse them.
  for (const entry of PROXY_MATCHER) {
    assert.equal(typeof entry, "string");
  }
});

test("the proxy's exported matcher matches the canonical list exactly", () => {
  // Next.js parses `config.matcher` at build time, so proxy.ts must inline the
  // literals rather than spread an imported constant. This assertion is what
  // stops the two copies from drifting.
  const source = readFileSync(
    resolve(dirname(fileURLToPath(import.meta.url)), "..", "..", "proxy.ts"),
    "utf8",
  );
  const block = source.slice(source.indexOf("export const config"));
  const literals = [...block.matchAll(/"([^"]+)"/g)].map((match) => match[1]);
  assert.deepEqual(literals, [...PROXY_MATCHER]);
});

test("an authenticated visitor on /login goes to /start, never /dashboard", () => {
  assert.deepEqual(decideProxyRoute({ pathname: "/login", authenticated: true }), {
    kind: "redirect",
    pathname: "/start",
  });
});

test("an unauthenticated visitor on any protected page goes to /login", () => {
  for (const prefix of PROTECTED_PREFIXES) {
    assert.deepEqual(
      decideProxyRoute({ pathname: prefix, authenticated: false }),
      { kind: "redirect", pathname: "/login" },
      prefix,
    );
    assert.deepEqual(
      decideProxyRoute({ pathname: `${prefix}/nested`, authenticated: false }),
      { kind: "redirect", pathname: "/login" },
      prefix,
    );
  }
});

test("no decision can produce a redirect loop", () => {
  const paths = [
    "/start",
    "/start/nested",
    "/dashboard",
    "/select-organization",
    "/no-access",
    "/no-sites",
    "/onboarding/first-site",
    "/login",
    "/signup",
    "/auth/callback",
    "/invite",
    "/",
    "/invite/resolve",
  ];
  for (const authenticated of [true, false]) {
    for (const pathname of paths) {
      const decision = decideProxyRoute({ pathname, authenticated });
      if (decision.kind !== "redirect") continue;
      // Follow the hop once; it must not come straight back.
      const second = decideProxyRoute({ pathname: decision.pathname, authenticated });
      assert.notDeepEqual(second, decision, `loop: ${pathname} (authenticated=${authenticated})`);
      assert.notEqual(second.kind, "redirect", `loop: ${pathname} (authenticated=${authenticated})`);
    }
  }
});

test("authenticated /signup, /invite and /auth/callback are never redirected", () => {
  for (const pathname of ["/signup", "/invite", "/invite/resolve", "/invite/accept", "/auth/callback", "/", "/dashboard"]) {
    assert.deepEqual(
      decideProxyRoute({ pathname, authenticated: true }),
      { kind: "pass" },
      pathname,
    );
  }
});

test("unauthenticated public auth-flow routes pass through untouched", () => {
  for (const pathname of ["/login", "/signup", "/auth/callback", "/invite", "/invite/resolve", "/invite/accept"]) {
    assert.deepEqual(
      decideProxyRoute({ pathname, authenticated: false }),
      { kind: "pass" },
      pathname,
    );
  }
});

test("the session-preserving redirect keeps refreshed Supabase cookies", () => {
  // Regression guard: a plain NextResponse.redirect() silently drops the
  // rotated session cookies written during refresh, which logs the user out on
  // every protected -> /login -> /start hop.
  const plan = planProxyRedirect({
    requestUrl: new URL("https://gymtrack.example/dashboard?organization=org-1"),
    pathname: "/login",
    sessionCookies: [
      { name: "sb-access-token", value: "rotated-access" },
      { name: "sb-refresh-token", value: "rotated-refresh" },
    ],
    sessionHeaders: (name) =>
      name === "cache-control" ? "no-store, must-revalidate" : null,
  });

  assert.equal(plan.url.pathname, "/login");
  assert.deepEqual(
    plan.cookies.map((cookie) => cookie.name).sort(),
    ["sb-access-token", "sb-refresh-token"],
  );
  assert.equal(plan.cookies.find((c) => c.name === "sb-access-token").value, "rotated-access");
  assert.deepEqual(plan.headers, { "cache-control": "no-store, must-revalidate" });
});

test("the session-preserving redirect carries an empty session unchanged", () => {
  const plan = planProxyRedirect({
    requestUrl: new URL("https://gymtrack.example/start"),
    pathname: "/login",
    sessionCookies: [],
    sessionHeaders: () => null,
  });
  assert.equal(plan.url.pathname, "/login");
  assert.deepEqual(plan.cookies, []);
  assert.deepEqual(plan.headers, {});
});

test("the session-preserving redirect drops any caller-supplied query or fragment", () => {
  const plan = planProxyRedirect({
    requestUrl: new URL("https://gymtrack.example/login?next=https://evil.example#token=leak"),
    pathname: "/start",
    sessionCookies: [],
    sessionHeaders: () => null,
  });
  assert.equal(plan.url.pathname, "/start");
  assert.equal(plan.url.search, "", "a proxy redirect must not forward an attacker-chosen destination");
  assert.equal(plan.url.hash, "");
  assert.equal(plan.url.href.includes("evil.example"), false);
  assert.equal(plan.url.href.includes("token"), false);
});

test("every session-scoped header present on the session response is carried over", () => {
  const present = new Map([
    ["cache-control", "private, no-store"],
    ["expires", "0"],
    ["pragma", "no-cache"],
    ["x-ignored-hop-by-hop", "should not travel"],
  ]);
  const plan = planProxyRedirect({
    requestUrl: new URL("https://gymtrack.example/dashboard"),
    pathname: "/login",
    sessionCookies: [{ name: "a", value: "1" }],
    sessionHeaders: (name) => present.get(name) ?? null,
  });
  assert.deepEqual(Object.keys(plan.headers).sort(), ["cache-control", "expires", "pragma"]);
  assert.equal(plan.headers.pragma, "no-cache");
});

test("an invalidated API session can reach reauthentication with a signed cookie", () => {
  assert.deepEqual(decideProxyRoute({
    pathname: "/login",
    authenticated: true,
    reauthenticate: true,
  }), { kind: "pass" });
});

test("JSON and CSV dashboard route handlers bypass proxy redirects", () => {
  for (const pathname of [...PROXY_PASSTHROUGH_ROUTES, "/dashboard/deadlines/message-texts", "/dashboard/deadlines/reminder-queue", "/dashboard/deadlines/reminder-state"]) {
    assert.deepEqual(
      decideProxyRoute({ pathname, authenticated: false }),
      { kind: "pass" },
      pathname,
    );
  }
});

test("transient auth outages pass through instead of redirecting active users to login", () => {
  assert.deepEqual(
    decideProxyRoute({ pathname: "/dashboard", authenticated: false, authUnavailable: true }),
    { kind: "pass" },
  );
  assert.equal(isTransientProxyAuthError({ name: "AuthRetryableFetchError", status: 0 }), true);
  assert.equal(isTransientProxyAuthError({ name: "TimeoutError" }), true);
  assert.equal(isTransientProxyAuthError({ status: 503, message: "service unavailable" }), true);
  assert.equal(isTransientProxyAuthError({ message: "Failed to fetch JWKS" }), true);
  assert.equal(isTransientProxyAuthError({ name: "AuthSessionMissingError", status: 400 }), false);
  assert.equal(isTransientProxyAuthError({ name: "AuthApiError", status: 401 }), false);
  assert.equal(isTransientProxyAuthError({ name: "AuthApiError", status: 403 }), false);
});
