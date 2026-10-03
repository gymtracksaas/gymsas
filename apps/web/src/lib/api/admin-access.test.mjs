import test from "node:test";
import assert from "node:assert/strict";

import { decideAdminAccess } from "./admin-access.ts";
import { getMeContext } from "./me-context.ts";

/**
 * Platform Admin authorization for `/admin`, exercised end-to-end through the
 * canonical `getMeContext()` with an injected auth resolver and fetcher.
 *
 * This replaces a temporary second capability parser that read
 * `/v1/me/context` independently. The rule that must survive that deletion is
 * the one a naive rewrite gets wrong: a `200` carrying `platformAdmin: false` is
 * an access denial, not a transport problem. Only a malformed capability is
 * "unavailable", and it must never be reported as "you do not have access".
 *
 * No test here reaches a network: the fetcher is always a stub and the API URL
 * is the reserved `.test` TLD.
 */

const API_URL = "https://api.example.test";
const BYPASS_SECRET = "server-only-bypass-sentinel";
const USER = { id: "admin-user-1", email: "admin@example.test" };

async function withApiEnv(env, fn) {
  const previousUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  if (env.NEXT_PUBLIC_API_URL === undefined) delete process.env.NEXT_PUBLIC_API_URL;
  else process.env.NEXT_PUBLIC_API_URL = env.NEXT_PUBLIC_API_URL;
  if (env.GYMTRACK_API_PROTECTION_BYPASS_SECRET === undefined) {
    delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  } else {
    process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  }
  try {
    return await fn();
  } finally {
    if (previousUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousUrl;
    if (previousBypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
    else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = previousBypass;
  }
}

const AUTH_ENV = {
  NEXT_PUBLIC_API_URL: API_URL,
  GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET,
};

/** Drive the canonical context read with a stubbed `/v1/me/context`. */
async function decideVia(fetcher) {
  return decideAdminAccess(
    await getMeContext({
      resolveAuth: async () => ({ user: USER, accessToken: "supabase-jwt" }),
      fetcher,
    }),
  );
}

const contextPayload = (platformAdmin) => ({
  user: { id: USER.id, email: USER.email },
  organizations: [],
  platformAdmin,
});

test("an authorized Platform Admin reaches Admin Lite", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    const calls = [];
    const decision = await decideVia(async (url, init) => {
      calls.push({ url, init });
      return Response.json(contextPayload(true));
    });
    assert.deepEqual(decision, { kind: "authorized" });
    // One canonical call, through the one transport, with the bearer and the
    // server-only bypass attached and caching disabled.
    assert.equal(calls.length, 1);
    assert.equal(calls[0].url, `${API_URL}/v1/me/context`);
    assert.equal(calls[0].init.headers.Authorization, "Bearer supabase-jwt");
    assert.equal(calls[0].init.headers["x-vercel-protection-bypass"], BYPASS_SECRET);
    assert.equal(calls[0].init.cache, "no-store");
  });
});

test("a 200 stating platformAdmin false denies /admin — it is not merely a 403 case", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    assert.deepEqual(
      await decideVia(async () => Response.json(contextPayload(false))),
      { kind: "forbidden" },
    );
  });
});

test("a 403 from the API is an explicit denial", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    assert.deepEqual(
      await decideVia(async () => new Response("", { status: 403 })),
      { kind: "forbidden" },
    );
  });
});

test("a missing session is unauthenticated, and never reaches the API", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    let called = false;
    const decision = decideAdminAccess(
      await getMeContext({
        resolveAuth: async () => ({ user: null, accessToken: null }),
        fetcher: async () => {
          called = true;
          return Response.json(contextPayload(true));
        },
      }),
    );
    assert.deepEqual(decision, { kind: "unauthenticated" });
    assert.equal(called, false);
  });
});

test("an API outage is unavailable and is never reported as an access denial", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    for (const fetcher of [
      async () => {
        throw new Error("ECONNREFUSED");
      },
      async () => new Response("", { status: 503 }),
      async () => new Response("<html>edge</html>", { status: 200 }),
    ]) {
      assert.deepEqual(await decideVia(fetcher), { kind: "unavailable" });
    }
  });
});

test("an unconfigured API URL is unavailable, not forbidden", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    assert.deepEqual(
      await decideVia(async () => Response.json(contextPayload(true))),
      { kind: "unavailable" },
    );
  });
});

test("a throwing auth resolver is unavailable, not unauthenticated", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    assert.deepEqual(
      decideAdminAccess(
        await getMeContext({
          resolveAuth: async () => {
            throw new Error("module resolution fault");
          },
          fetcher: async () => Response.json(contextPayload(true)),
        }),
      ),
      { kind: "unavailable" },
    );
  });
});

test("a malformed or missing capability fails closed to unavailable, never to forbidden", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    for (const platformAdmin of [null, "true", "false", 1, 0, {}, []]) {
      assert.deepEqual(
        await decideVia(async () => Response.json(contextPayload(platformAdmin))),
        { kind: "unavailable" },
        `platformAdmin=${JSON.stringify(platformAdmin)} must not become a denial`,
      );
    }
    const omitted = contextPayload(false);
    delete omitted.platformAdmin;
    assert.deepEqual(
      await decideVia(async () => Response.json(omitted)),
      { kind: "unavailable" },
      "a missing capability must not become a denial",
    );
  });
});

test("a Platform Admin with zero organizations is still authorized", async () => {
  await withApiEnv(AUTH_ENV, async () => {
    assert.deepEqual(
      await decideVia(async () =>
        Response.json({
          user: { id: USER.id, email: USER.email },
          organizations: [],
          platformAdmin: true,
        }),
      ),
      { kind: "authorized" },
    );
  });
});

test("decideAdminAccess is total: exactly four outcomes, no default path", () => {
  const outcomes = new Set([
    decideAdminAccess({ ok: true, context: { platformAdmin: true } }),
    decideAdminAccess({ ok: true, context: { platformAdmin: false } }),
    decideAdminAccess({ ok: false, reason: "unauthenticated" }),
    decideAdminAccess({ ok: false, reason: "forbidden" }),
    decideAdminAccess({ ok: false, reason: "unavailable" }),
  ].map((decision) => decision.kind));
  assert.deepEqual([...outcomes].sort(), ["authorized", "forbidden", "unauthenticated", "unavailable"]);
});