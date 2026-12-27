/**
 * Request-scoped memoization of `getVerifiedAuth()`.
 *
 * The unit under test is `getVerifiedAuth`, the request-scoped verified
 * identity used by the server-side API transport. A single Admin Server
 * Component render issues many outbound API calls, and every one of them
 * reached the auth resolver independently. This file pins the two properties
 * that matter:
 *
 *   1. One render resolves identity once, however many callers ask.
 *   2. Memoization can never carry an identity across requests.
 *
 * Property 2 is the security-relevant one, so it is asserted directly rather
 * than inferred: two renders are simulated with different identities, plus the
 * no-render (Route Handler) path, and each is checked to observe only its own
 * result.
 *
 * ## Why this file installs a module loader
 *
 * Three things make the real code path unreachable from `node --test`:
 *
 *   - React's `cache()` only memoizes in the `react-server` build. In the
 *     default build it is a passthrough (`exports.cache = function (fn) {
 *     return function () { return fn.apply(null, arguments); } }`), so a plain
 *     test would observe N resolutions and wrongly report the feature broken.
 *     This file resolves `react` to the `react-server` build that Next.js
 *     itself selects for Server Components.
 *   - `server.ts` imports `next/headers`, which requires a Next request scope.
 *   - `server.ts` imports `@supabase/ssr`, which would reach the Auth server.
 *
 * `module.registerHooks` stubs only the two I/O edges (`next/headers`,
 * `@supabase/ssr`) and maps the `@/lib/supabase/server` alias onto the real
 * module. Everything under test is the real source.
 *
 * The render scope is simulated by installing React's per-request async
 * dispatcher. That is the same slot React's server renderer sets per request,
 * and the same slot `cache()` reads. Asserting on it is what makes "request
 * scoped" a tested property instead of a comment.
 *
 * Following `server-api.ts`'s existing test convention, the transport is
 * driven with an injected `resolveAuth`; the lazy default import of the real
 * helper is never used.
 */

import module from "node:module";
import path from "node:path";
import { createRequire } from "node:module";
import test, { afterEach, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const SERVER_MODULE_PATH = pathToFileURL(path.join(HERE, "server.ts")).href;
const require = createRequire(import.meta.url);

function resolveReactServerBuild() {
  const packageDir = path.dirname(require.resolve("react/package.json"));
  for (const file of [
    "react.react-server.development.js",
    "react.react-server.production.js",
  ]) {
    const candidate = path.join(packageDir, "cjs", file);
    if (require.resolve.paths && fileURLToPathSafe(candidate)) {
      return pathToFileURL(candidate).href;
    }
  }
  throw new Error(
    "Could not locate the React react-server build. Memoization semantics " +
      "cannot be asserted against the default build, which is a passthrough.",
  );
}

function fileURLToPathSafe(candidate) {
  try {
    return require("node:fs").existsSync(candidate);
  } catch {
    return false;
  }
}

const REACT_SERVER_BUILD = resolveReactServerBuild();

/**
 * Stub of `next/headers`. Records that the request-scoped cookie store was
 * read, and exposes the cookies the test wants the Supabase client to see.
 */
const NEXT_HEADERS_STUB = `
export async function cookies() {
  const probe = globalThis.__gymtrackSupabaseProbe;
  probe.counts.cookieStore += 1;
  return {
    getAll() {
      probe.counts.cookieGetAll += 1;
      return probe.cookies;
    },
    set() {
      probe.counts.cookieWrites += 1;
    },
  };
}
`;

/**
 * Stub of `@supabase/ssr`. Replaces the network edge with test-controlled
 * answers and counts how many times a client was actually constructed.
 */
const SUPABASE_SSR_STUB = `
export const combineChunks = async () => null;
export const stringFromBase64URL = (value) => value;
export function createServerClient(url, publishableKey, options) {
  const probe = globalThis.__gymtrackSupabaseProbe;
  probe.counts.client += 1;
  probe.clientArgs.push({ url, publishableKey });
  return {
    auth: {
      async getClaims(token) {
        probe.counts.claims += 1;
        return probe.claims(token);
      },
      async getSession() {
        probe.counts.session += 1;
        return probe.session();
      },
    },
    cookieOptions: options.cookies,
  };
}
`;

module.registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "next/headers") {
      return { url: "test-stub:next-headers", shortCircuit: true };
    }
    if (specifier === "@supabase/ssr") {
      return { url: "test-stub:supabase-ssr", shortCircuit: true };
    }
    if (specifier === "react") {
      return { url: REACT_SERVER_BUILD, shortCircuit: true };
    }
    if (specifier === "@/lib/supabase/server") {
      return { url: SERVER_MODULE_PATH, shortCircuit: true };
    }
    return nextResolve(specifier, context);
  },
  load(url, context, nextLoad) {
    if (url === "test-stub:next-headers") {
      return { format: "module", source: NEXT_HEADERS_STUB, shortCircuit: true };
    }
    if (url === "test-stub:supabase-ssr") {
      return { format: "module", source: SUPABASE_SSR_STUB, shortCircuit: true };
    }
    return nextLoad(url, context);
  },
});

const reactServer = await import(REACT_SERVER_BUILD);
const internals =
  reactServer.__SERVER_INTERNALS_DO_NOT_USE_OR_WARN_USERS_THEY_CANNOT_UPGRADE;

const { getVerifiedAuth, createServerSupabaseClient } = await import("./server.ts");
const { getRequestAuth } = await import("../api/auth.ts");
const { NO_SESSION_CODE, UNAUTHENTICATED_STATUS, requestGymtrackApi } = await import(
  "../api/server-api.ts"
);

const ADMIN_USER = "11111111-1111-4111-8111-111111111111";
const OTHER_USER = "22222222-2222-4222-8222-222222222222";

const API_URL_SENTINEL = "https://api.stub.invalid";
const SUPABASE_URL_SENTINEL = "https://project.stub.invalid";
const PUBLISHABLE_KEY_SENTINEL = "sb-stub-publishable-key";

const probe = {
  counts: { client: 0, claims: 0, session: 0, cookieStore: 0, cookieGetAll: 0, cookieWrites: 0 },
  clientArgs: [],
  cookies: [],
  claims: () => ({ data: null, error: new Error("no claims configured") }),
  session: () => ({ data: { session: null }, error: null }),
};
globalThis.__gymtrackSupabaseProbe = probe;

function claimsOk(overrides = {}) {
  return {
    data: { claims: { sub: ADMIN_USER, email: "admin@example.test", ...overrides } },
    error: null,
  };
}

function sessionOk(accessToken, sessionUser = { id: "session-user-should-not-win" }) {
  return {
    data: { session: { access_token: accessToken, user: sessionUser } },
    error: null,
  };
}

/** Install React's per-request async dispatcher, as the server renderer does. */
function beginRender() {
  const stores = new Map();
  internals.A = {
    getCacheForType(factory) {
      if (!stores.has(factory)) stores.set(factory, new Map());
      return stores.get(factory);
    },
    cacheSignal() {
      return null;
    },
  };
  return () => {
    internals.A = null;
  };
}

let envKeys = [
  "NEXT_PUBLIC_API_URL",
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY",
];
let savedEnv;

beforeEach(() => {
  savedEnv = new Map(envKeys.map((key) => [key, process.env[key]]));
  process.env.NEXT_PUBLIC_API_URL = API_URL_SENTINEL;
  process.env.NEXT_PUBLIC_SUPABASE_URL = SUPABASE_URL_SENTINEL;
  process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY = PUBLISHABLE_KEY_SENTINEL;
  probe.counts = {
    client: 0,
    claims: 0,
    session: 0,
    cookieStore: 0,
    cookieGetAll: 0,
    cookieWrites: 0,
  };
  probe.clientArgs = [];
  probe.cookies = [];
  probe.claims = () => ({ data: null, error: new Error("no claims configured") });
  probe.session = () => ({ data: { session: null }, error: null });
});

afterEach(() => {
  // A leaked dispatcher would let one test's memoized identity satisfy the
  // next test's request. Never let that happen silently.
  internals.A = null;
  for (const key of envKeys) {
    const value = savedEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

test("one render resolves identity once no matter how many callers ask", async () => {
  assert.ok(internals, "React react-server internals are required by this test.");
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const endRender = beginRender();

  // Mirrors the Admin directory loader's observed shape: many outbound API
  // calls, each resolving auth independently, all within one render.
  const results = [];
  for (let call = 0; call < 35; call += 1) {
    results.push(await getVerifiedAuth());
  }

  endRender();

  // One resolution means one client build, one cookie-store read and one
  // verification, regardless of how many callers asked.
  assert.deepEqual(
    { client: probe.counts.client, cookieStore: probe.counts.cookieStore, claims: probe.counts.claims, session: probe.counts.session },
    { client: 1, cookieStore: 1, claims: 1, session: 1 },
    "35 callers in one render must produce exactly one resolution",
  );
  for (const result of results) {
    assert.deepEqual(result, {
      userId: ADMIN_USER,
      email: "admin@example.test",
      accessToken: "token-a",
    });
  }
});

test("concurrent callers in one render share a single in-flight resolution", async () => {
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const endRender = beginRender();

  const [first, second, third] = await Promise.all([
    getVerifiedAuth(),
    getVerifiedAuth(),
    getVerifiedAuth(),
  ]);
  endRender();

  assert.equal(probe.counts.client, 1);
  assert.equal(probe.counts.claims, 1);
  assert.equal(probe.counts.session, 1);
  // Same request, same answer, including object identity: the promise was
  // shared rather than each caller re-resolving to an equivalent copy.
  assert.equal(first, second);
  assert.equal(second, third);
});

test("separate renders do not share a resolved identity", async () => {
  const first = beginRender();
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const adminA = await getVerifiedAuth();
  await getVerifiedAuth();
  first();

  // A different request must re-resolve, and must resolve to *its* identity.
  const second = beginRender();
  probe.claims = () => claimsOk({ sub: OTHER_USER, email: "other@example.test" });
  probe.session = () => sessionOk("token-b");
  const adminB = await getVerifiedAuth();
  const adminBAgain = await getVerifiedAuth();
  second();

  assert.equal(probe.counts.client, 2, "each render resolves once");
  assert.deepEqual(adminA, {
    userId: ADMIN_USER,
    email: "admin@example.test",
    accessToken: "token-a",
  });
  assert.deepEqual(adminB, {
    userId: OTHER_USER,
    email: "other@example.test",
    accessToken: "token-b",
  });
  assert.equal(adminBAgain, adminB, "the second render is internally consistent");
});

test("no render in progress resolves on every call and leaks nothing", async () => {
  // Route Handlers and other non-RSC callers have no dispatcher. `cache()`
  // must degrade to a direct call rather than accumulate module state.
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const first = await getVerifiedAuth();

  probe.claims = () => claimsOk({ sub: OTHER_USER, email: "other@example.test" });
  probe.session = () => sessionOk("token-b");
  const second = await getVerifiedAuth();

  assert.equal(probe.counts.client, 2, "no memoization without a render");
  assert.equal(first.accessToken, "token-a");
  assert.equal(second.accessToken, "token-b");
  assert.equal(second.userId, OTHER_USER);
});

test("an unauthenticated request resolves to null once per render", async () => {
  probe.claims = () => ({ data: null, error: Object.assign(new Error("invalid claim"), { name: "AuthInvalidJwtError" }) });
  const endRender = beginRender();

  const results = await Promise.all([
    getVerifiedAuth(),
    getVerifiedAuth(),
    getVerifiedAuth(),
  ]);
  endRender();

  assert.deepEqual(results, [null, null, null]);
  assert.equal(probe.counts.client, 1);
  assert.equal(probe.counts.session, 1);
  assert.equal(probe.counts.claims, 0, "no token to verify");
});

test("an expired or signature-invalid token resolves to null", async () => {
  probe.session = () => sessionOk("bad-token");
  probe.claims = () => ({ data: null, error: Object.assign(new Error("jwt expired"), { name: "AuthInvalidJwtError" }) });

  assert.equal(await getVerifiedAuth(), null);
  assert.equal(probe.counts.session, 1);
  assert.equal(probe.counts.claims, 1);
});

test("verified claims without a usable subject resolve to null", async () => {
  probe.session = () => sessionOk("token-a");
  for (const sub of ["", undefined]) {
    probe.claims = () => claimsOk({ sub });
    assert.equal(await getVerifiedAuth(), null);
  }
  assert.equal(probe.counts.claims, 2);
});

for (const code of ["refresh_token_not_found", "refresh_token_already_used", "session_expired"]) {
  test(`${code} resolves to signed out at either authentication stage`, async () => {
    const error = Object.assign(new Error("session rejected"), { code });
    probe.session = () => ({ data: { session: null }, error });
    assert.equal(await getVerifiedAuth(), null);
    assert.equal(probe.counts.claims, 0);
    probe.session = () => sessionOk("token-a");
    probe.claims = () => ({ data: null, error });
    assert.equal(await getVerifiedAuth(), null);
    assert.equal(probe.counts.claims, 1);
  });
}

test("a session with an empty access token resolves to null", async () => {
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("");
  const endRender = beginRender();

  assert.equal(await getVerifiedAuth(), null);
  endRender();
});

test("identity comes from verified claims, never from the session user object", async () => {
  probe.claims = () => claimsOk();
  // The session claims to belong to someone else. It must not be trusted.
  probe.session = () => sessionOk("token-a", { id: OTHER_USER, email: "attacker@example.test" });
  const endRender = beginRender();

  const auth = await getVerifiedAuth();
  endRender();

  assert.equal(auth.userId, ADMIN_USER);
  assert.equal(auth.email, "admin@example.test");
  assert.equal(auth.accessToken, "token-a");
});

test("the session is read once and its exact token is verified before forwarding", async () => {
  const order = [];
  probe.claims = (token) => {
    order.push(["getClaims", token]);
    return claimsOk();
  };
  probe.session = () => {
    order.push("getSession");
    return sessionOk("token-a");
  };
  const endRender = beginRender();

  const auth = await getVerifiedAuth();
  endRender();

  assert.deepEqual(order, ["getSession", ["getClaims", "token-a"]]);
  assert.equal(auth.accessToken, "token-a");
});

test("a claim without a usable email omits the email field", async () => {
  probe.claims = () => ({ data: { claims: { sub: ADMIN_USER } }, error: null });
  probe.session = () => sessionOk("token-a");
  const endRender = beginRender();

  const auth = await getVerifiedAuth();
  endRender();

  assert.deepEqual(auth, { userId: ADMIN_USER, accessToken: "token-a" });
  assert.equal("email" in auth, false);

  probe.claims = () => ({ data: { claims: { sub: ADMIN_USER, email: "" } }, error: null });
  const second = beginRender();
  const withoutEmail = await getVerifiedAuth();
  second();

  assert.equal("email" in withoutEmail, false);
});

test("missing Supabase configuration still throws rather than reporting anonymous", async () => {
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  const endRender = beginRender();

  await assert.rejects(getVerifiedAuth(), /NEXT_PUBLIC_SUPABASE_URL/);
  endRender();

  delete process.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY;
  const second = beginRender();
  await assert.rejects(getVerifiedAuth(), /NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY/);
  second();
});

test("the default client adapter still exposes the request cookie store", async () => {
  probe.cookies = [{ name: "sb-access-token", value: "cookie-sentinel" }];
  const client = await createServerSupabaseClient();

  assert.deepEqual(
    client.cookieOptions.getAll(),
    [{ name: "sb-access-token", value: "cookie-sentinel" }],
  );
  assert.equal(probe.counts.cookieGetAll, 1);
});

test("the cookie store is read once per render", async () => {
  probe.cookies = [{ name: "sb-access-token", value: "cookie-sentinel" }];
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const endRender = beginRender();

  await getVerifiedAuth();
  await getVerifiedAuth();
  endRender();

  assert.equal(probe.counts.cookieStore, 1, "cookies() read once per render");
});

test("the request cookie store is written only when a session cookie changes", async () => {
  probe.cookies = [{ name: "sb-session", value: "current" }];
  const { cookieOptions } = await createServerSupabaseClient();
  cookieOptions.setAll([{ name: "sb-session", value: "current", options: {} }, { name: "sb-session.1", value: "", options: {} }]);
  assert.equal(probe.counts.cookieWrites, 0);
  cookieOptions.setAll([{ name: "sb-session", value: "rotated", options: {} }]);
  cookieOptions.setAll([{ name: "sb-session", value: "", options: {} }]);
  assert.equal(probe.counts.cookieWrites, 2);
});

test("the memoized helper is a cache wrapper, not the raw resolver", () => {
  assert.equal(typeof getVerifiedAuth, "function");
  assert.notEqual(
    getVerifiedAuth.name,
    "resolveVerifiedAuth",
    "callers must reach the cached wrapper, not the un-memoized resolver",
  );
});

test("getRequestAuth maps the memoized identity without re-resolving it", async () => {
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");
  const endRender = beginRender();

  const [first, second] = await Promise.all([getRequestAuth(), getRequestAuth()]);
  endRender();

  assert.equal(probe.counts.client, 1, "getRequestAuth must not bypass the memo");
  assert.deepEqual(first, {
    user: { id: ADMIN_USER, email: "admin@example.test" },
    accessToken: "token-a",
  });
  assert.deepEqual(second, first);
});

test("getRequestAuth preserves unexpected Auth infrastructure failures as unavailable", async () => {
  probe.session = () => sessionOk("token-a");
  probe.claims = () => ({ data: null, error: new Error("temporary Auth network failure") });
  const endRender = beginRender();
  assert.deepEqual(await getRequestAuth(), {
    user: null,
    accessToken: null,
    failure: "unavailable",
  });
  endRender();
});

test("an unauthenticated render makes the transport report no session", async () => {
  probe.claims = () => ({ data: null, error: Object.assign(new Error("invalid claim"), { name: "AuthInvalidJwtError" }) });
  const endRender = beginRender();

  await assert.rejects(requestGymtrackApi("/v1/admin/organizations"), (error) => {
    assert.equal(error.status, UNAUTHENTICATED_STATUS);
    assert.equal(error.code, NO_SESSION_CODE);
    return true;
  });
  endRender();
});

test("many transport calls in one render resolve identity once and reuse the token", async () => {
  probe.claims = () => claimsOk();
  probe.session = () => sessionOk("token-a");

  const seen = [];
  const fetcher = async (url, init) => {
    seen.push({ url, authorization: init.headers.Authorization });
    return new Response(JSON.stringify({ ok: true }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  };

  const endRender = beginRender();
  // The transport's own convention: inject the resolver so the lazy default
  // import of the real helper is never relied on.
  for (let call = 0; call < 35; call += 1) {
    await requestGymtrackApi("/v1/admin/organizations", {
      resolveAuth: getRequestAuth,
      fetcher,
    });
  }
  endRender();

  assert.equal(probe.counts.client, 1, "35 transport calls must resolve auth once");
  assert.equal(seen.length, 35);
  for (const call of seen) {
    assert.equal(call.url, `${API_URL_SENTINEL}/v1/admin/organizations`);
    assert.equal(call.authorization, "Bearer token-a");
  }
});
