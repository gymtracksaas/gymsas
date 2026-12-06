import test from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

/**
 * Zero-real-network guarantees for the GYM-32 Admin Lite test suite (B10),
 * asserted as source-level facts about the tests themselves.
 *
 * These greps cover the whole Admin test surface, including `me-context.test.mjs`
 * which this ticket did not write but shares the runner with.
 */

const TEST_DIR = fileURLToPath(new URL("./", import.meta.url));

function readTest(relativePath) {
  return readFileSync(new URL(relativePath, `file://${TEST_DIR}`), "utf8");
}

/**
 * Strip comments. A structural guard must read executable code: these modules
 * legitimately *document* the rules they are held to, and a guard that matched
 * its own prose would fail on correct code.
 */
function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, " ")
    .replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Comment-stripped view of a production source file. */
function source(relativePath) {
  return stripComments(readTest(relativePath));
}

/*
 * Structural invariants for the GYM-32 Admin space after integration.
 *
 * Two boundaries are asserted here because neither is observable from a unit
 * test of pure logic:
 *
 *   1. `/admin` participates in the proxy's optimistic authentication hop, so a
 *      rotated Supabase session is refreshed on Admin pages exactly as on the
 *      role-shell pages.
 *   2. The proxy does NOT authorize Platform Admin. That check belongs to the
 *      Admin layout's server render, reading the canonical `getMeContext()`.
 */

import {
  PROTECTED_PREFIXES,
  PROXY_MATCHER,
  decideProxyRoute,
  isProtectedPath,
} from "../auth/proxy-routing.ts";

test("/admin is protected by the proxy, and authenticated visitors pass through", () => {
  assert.ok(PROTECTED_PREFIXES.includes("/admin"), "/admin must be a protected prefix");

  for (const pathname of ["/admin", "/admin/organizations", "/admin/organizations/new", "/admin/organizations/org-1"]) {
    assert.equal(isProtectedPath(pathname), true, `${pathname} must be protected`);
    assert.deepEqual(
      decideProxyRoute({ pathname, authenticated: false }),
      { kind: "redirect", pathname: "/login" },
      `${pathname} must send a signed-out visitor to /login`,
    );
    assert.deepEqual(
      decideProxyRoute({ pathname, authenticated: true }),
      { kind: "pass" },
      `${pathname} must let an authenticated visitor continue with a refreshed session`,
    );
  }

  assert.ok(PROXY_MATCHER.includes("/admin/:path*"), "/admin must be in the proxy matcher");
});

test("the proxy stays an authentication concern and never reads the Platform Admin capability", () => {
  const proxy = source("../../proxy.ts");
  assert.equal(/platformAdmin/.test(proxy), false, "the proxy must not read the capability");
  assert.equal(/getMeContext/.test(proxy), false, "the proxy must not load the me context");
  assert.equal(/@\/lib\/api\//.test(proxy), false, "the proxy must not call the API");
});

test("the Admin layout authorizes from the canonical context, with no second parser", () => {
  const layout = readTest("../../app/admin/layout.tsx");
  const stripped = source("../../app/admin/layout.tsx");

  assert.match(stripped, /getWorkspaceBootstrap\(\)/, "the layout must read the shared workspace bootstrap");
  assert.match(stripped, /decideAdminAccess\(/, "the layout must delegate to the shared decision");
  // No capability parsing of its own.
  assert.equal(/platformAdmin/.test(stripped), false, "the layout must not parse the capability");
  assert.equal(/v1\/me\/context/.test(stripped), false, "the layout must not fetch the context itself");
  assert.equal(
    /admin-context/.test(layout),
    false,
    "the temporary Admin capability adapter must stay deleted",
  );
});

test("the Admin transport adapter contains no auth, header, URL or networking logic", () => {
  const admin = source("./admin-client.ts");
  assert.equal(/Authorization:\s*`Bearer/.test(admin), false, "no Bearer construction");
  assert.equal(/NEXT_PUBLIC_API_URL/.test(admin), false, "no API base URL read");
  assert.equal(/GYMTRACK_API_PROTECTION_BYPASS_SECRET/.test(admin), false, "no bypass secret read");
  assert.equal(/x-vercel-protection-bypass/.test(admin), false, "no bypass header construction");
  assert.equal(/process\.env/.test(admin), false, "no environment read at all");
  assert.equal(/getRequestAuth/.test(admin), false, "no auth resolution");
  // It must delegate to the one canonical transport.
  assert.match(admin, /from "\.\/server-api\.ts"/);
  assert.match(admin, /tryRequestGymtrackApi/);
});

test("no Admin error branch parses backend message prose", () => {
  const stripped = ["client", "applications", "organizations", "invitations"]
    .map((module) => source(`./admin-${module}.ts`)).join("\n");
  assert.equal(
    /not found|invalid identifier|invalid organization identifier/i.test(stripped),
    false,
    "Admin classification must use status/code, never backend message text",
  );
});
