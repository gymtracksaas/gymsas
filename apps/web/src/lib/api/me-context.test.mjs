import test from "node:test";
import assert from "node:assert/strict";
import { buildApiHeaders } from "./server-api.ts";
import {
  getMeContext,
  isSupportedSiteTimezone,
  getMeContextForAuth,
  normalizeContext,
  normalizePlatformAdmin,
  normalizeSelectedWorkspace,
  normalizeWorkspaceAnnouncementSummary,
} from "./me-context.ts";

const auth = {
  user: { id: "user-1", email: "owner@example.com" },
  accessToken: "supabase-jwt",
};

/**
 * Runs `fn` with a temporary API environment. No test ever reaches a real host:
 * the fetcher is always a stub and `NEXT_PUBLIC_API_URL` always points at the
 * reserved `.test` TLD.
 */
async function withApiEnv(env, fn) {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  if (env.NEXT_PUBLIC_API_URL === undefined) delete process.env.NEXT_PUBLIC_API_URL;
  else process.env.NEXT_PUBLIC_API_URL = env.NEXT_PUBLIC_API_URL;
  if (env.GYMTRACK_API_PROTECTION_BYPASS_SECRET === undefined) {
    delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  } else {
    process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET =
      env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  }
  try {
    return await fn();
  } finally {
    if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;
    if (previousBypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
    else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = previousBypass;
  }
}

const API_URL = "https://api.example.test";

test("authenticated API headers always include Bearer and pass the optional bypass unchanged", () => {
  const secret = "automation-bypass-value";
  assert.deepEqual(buildApiHeaders(auth.accessToken, secret), {
    Authorization: "Bearer supabase-jwt",
    "x-vercel-protection-bypass": secret,
  });
});

test("bypass header is omitted when the secret is absent or whitespace", () => {
  assert.deepEqual(buildApiHeaders(auth.accessToken), {
    Authorization: "Bearer supabase-jwt",
  });
  assert.deepEqual(buildApiHeaders(auth.accessToken, "  \t "), {
    Authorization: "Bearer supabase-jwt",
  });
});

test("401 and 403 retain their auth failure mappings; server and network errors are unavailable", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test///" }, async () => {
    for (const [status, reason] of [[401, "unauthenticated"], [403, "forbidden"], [500, "unavailable"]]) {
      const result = await getMeContextForAuth(auth, async (url, init) => {
        assert.equal(url, "https://api.example.test/v1/me/context");
        assert.equal(init.method, "GET");
        assert.equal(init.cache, "no-store");
        assert.equal(init.headers.Authorization, "Bearer supabase-jwt");
        assert.equal(init.headers["x-vercel-protection-bypass"], undefined);
        return new Response("", { status });
      });
      assert.deepEqual(result, status === 401
        ? { ok: false, reason, reauthenticate: true }
        : { ok: false, reason });
    }

    const networkFailure = await getMeContextForAuth(auth, async () => {
      throw new Error("network unavailable");
    });
    assert.deepEqual(networkFailure, { ok: false, reason: "unavailable" });
  });
});

test("missing API configuration is unavailable, never unauthenticated", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    let called = false;
    const result = await getMeContextForAuth(auth, async () => {
      called = true;
      return new Response("");
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
    assert.equal(called, false, "no request may be attempted without a base URL");
  });
});

test("missing credentials short-circuit to unauthenticated without a network call", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    let called = false;
    const fetcher = async () => {
      called = true;
      return new Response("");
    };
    assert.deepEqual(await getMeContextForAuth({ user: null, accessToken: "t" }, fetcher), {
      ok: false,
      reason: "unauthenticated",
    });
    assert.deepEqual(await getMeContextForAuth({ user: auth.user, accessToken: null }, fetcher), {
      ok: false,
      reason: "unauthenticated",
    });
    assert.equal(called, false);
  });
});

test("200 owner context is normalized without exposing the bypass value", async () => {
  const secret = "server-only-bypass-sentinel";
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: API_URL, GYMTRACK_API_PROTECTION_BYPASS_SECRET: secret },
    async () => {
      const result = await getMeContextForAuth(auth, async (_url, init) => {
        assert.equal(init.headers.Authorization, "Bearer supabase-jwt");
        assert.equal(init.headers["x-vercel-protection-bypass"], secret);
        return Response.json({
          user: { id: "user-1", email: "owner@example.com" },
          organizations: [{
            id: "00000000-0000-4000-8000-000000000001",
            name: "Gymtrack DEV Test Gym",
            role: "OWNER",
            status: "active",
            sites: [{ id: "site-1", name: "Main DEV Site", timezone: "Africa/Casablanca" }],
          }],
          platformAdmin: false,
        });
      });
      assert.deepEqual(result, {
        ok: true,
        context: {
          user: { id: "user-1", email: "owner@example.com" },
          organizations: [{
            id: "00000000-0000-4000-8000-000000000001",
            name: "Gymtrack DEV Test Gym",
            role: "owner",
            status: "active",
            sites: [{ id: "site-1", name: "Main DEV Site", timezone: "Africa/Casablanca" }],
            cashPinRequired: false,
            hasCashPin: false,
          }],
          platformAdmin: false,
        },
      });
      assert.equal(JSON.stringify(result).includes(secret), false);
    },
  );
});

test("platformAdmin true is preserved verbatim", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () =>
      Response.json({
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [],
        platformAdmin: true,
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.context.platformAdmin, true);
  });
});

test("platformAdmin false is preserved verbatim (not coerced, not defaulted)", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () =>
      Response.json({
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [],
        platformAdmin: false,
      }),
    );
    assert.equal(result.ok, true);
    if (result.ok) assert.equal(result.context.platformAdmin, false);
  });
});

test("missing or non-boolean platformAdmin fails closed as malformed, never as false", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const malformedValues = [
      ["missing", undefined],
      ["null", null],
      ['"true"', "true"],
      ["empty string", ""],
      ["1", 1],
      ["0", 0],
      ["object", {}],
      ["array", []],
      ["undefined literal", "undefined"],
    ];
    for (const [label, value] of malformedValues) {
      const payload = {
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [{
          id: "00000000-0000-4000-8000-000000000001",
          name: "Gym",
          role: "owner",
          status: "active",
          sites: [],
        }],
      };
      if (label !== "missing") payload.platformAdmin = value;
      const result = await getMeContextForAuth(auth, async () => Response.json(payload));
      assert.deepEqual(result, { ok: false, reason: "unavailable" }, `platformAdmin ${label}`);
    }
  });
});

test("normalizePlatformAdmin accepts only strict booleans", () => {
  assert.equal(normalizePlatformAdmin(true), true);
  assert.equal(normalizePlatformAdmin(false), false);
  for (const bad of [undefined, null, "true", "false", 1, 0, {}, [], NaN]) {
    assert.equal(normalizePlatformAdmin(bad), null, JSON.stringify(bad) ?? "undefined");
  }
});

test("malformed context never collapses into a zero-access / non-admin reading", () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  assert.equal(
    normalizeContext({ organizations: [] }, fallbackUser),
    null,
    "zero orgs without platformAdmin is malformed, not a valid zero-access context",
  );
  assert.equal(
    normalizeContext({ user: { id: "user-1" }, organizations: [], platformAdmin: "yes" }, fallbackUser),
    null,
  );
  assert.equal(
    normalizeContext("not-an-object", fallbackUser),
    null,
  );
  // The one valid zero-access reading: explicit capability, no organizations.
  const valid = normalizeContext(
    { user: { id: "user-1", email: "owner@example.com" }, organizations: [], platformAdmin: false },
    fallbackUser,
  );
  assert.deepEqual(valid, {
    user: { id: "user-1", email: "owner@example.com" },
    organizations: [],
    platformAdmin: false,
  });
});

test("organization cash flags normalize additively and fail closed when malformed", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const payload = (organization) => ({
      user: { id: "user-1", email: "owner@example.com" },
      organizations: [{
        id: "00000000-0000-4000-8000-000000000001",
        name: "Cash Gym",
        role: "owner",
        status: "active",
        sites: [],
        ...organization,
      }],
      platformAdmin: false,
    });

    const explicit = await getMeContextForAuth(auth, async () =>
      Response.json(payload({ cashPinRequired: true, hasCashPin: false })));
    assert.equal(explicit.ok, true);
    if (explicit.ok) {
      assert.equal(explicit.context.organizations[0]?.cashPinRequired, true);
      assert.equal(explicit.context.organizations[0]?.hasCashPin, false);
    }

    const absent = await getMeContextForAuth(auth, async () =>
      Response.json(payload({ cashPinRequired: undefined, hasCashPin: undefined })));
    assert.equal(absent.ok, true);
    if (absent.ok) {
      assert.equal(absent.context.organizations[0]?.cashPinRequired, false, "an omitted flag reads as false");
      assert.equal(absent.context.organizations[0]?.hasCashPin, false);
    }

    for (const bad of [{ cashPinRequired: "true" }, { cashPinRequired: 1 }, { hasCashPin: "yes" }, { hasCashPin: null }]) {
      const malformed = await getMeContextForAuth(auth, async () => Response.json(payload(bad)));
      assert.deepEqual(malformed, { ok: false, reason: "unavailable" }, JSON.stringify(bad));
    }
  });
});

test("organization lifecycle status is preserved and unknown status is rejected", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () =>
      Response.json({
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [{
          id: "00000000-0000-4000-8000-000000000001",
          name: "New Gym",
          role: "owner",
          status: "provisioning",
          sites: [],
        }],
        platformAdmin: false,
      }),
    );
    assert.deepEqual(result, {
      ok: true,
      context: {
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [{
          id: "00000000-0000-4000-8000-000000000001",
          name: "New Gym",
          role: "owner",
          status: "provisioning",
          sites: [],
          cashPinRequired: false,
          hasCashPin: false,
        }],
        platformAdmin: false,
      },
    });

    for (const status of ["active", "suspended"]) {
      const lifecycle = await getMeContextForAuth(auth, async () =>
        Response.json({
          user: { id: "user-1", email: "owner@example.com" },
          organizations: [{
            id: "00000000-0000-4000-8000-000000000001",
            name: "Lifecycle Gym",
            role: "owner",
            status,
            sites: [],
          }],
          platformAdmin: false,
        }),
      );
      assert.equal(lifecycle.ok, true);
      if (lifecycle.ok) assert.equal(lifecycle.context.organizations[0]?.status, status);
    }

    const unknown = await getMeContextForAuth(auth, async () =>
      Response.json({
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [{
          id: "00000000-0000-4000-8000-000000000002",
          name: "Unknown State",
          role: "owner",
          status: "deleting",
          sites: [],
        }],
        platformAdmin: false,
      }),
    );
    assert.deepEqual(unknown, { ok: false, reason: "unavailable" });
  });
});

test("owner and manager role normalization is unchanged", () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  const context = normalizeContext(
    {
      user: { id: "user-1", email: "owner@example.com" },
      organizations: [
        { id: "00000000-0000-4000-8000-000000000001", name: "Owned", role: "OWNER", status: "active", sites: [] },
        { id: "00000000-0000-4000-8000-000000000002", name: "Managed", role: "Manager", status: "active", sites: [] },
        { id: "00000000-0000-4000-8000-000000000003", name: "Bad role", role: "admin", status: "active", sites: [] },
      ],
      platformAdmin: true,
    },
    fallbackUser,
  );
  assert.equal(context, null, "unknown staff roles invalidate the proof instead of disappearing");
});

test("a custom role is additive and is never presented as manager", () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  const context = normalizeContext(
    {
      user: { id: "user-1", email: "owner@example.com" },
      organizations: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Custom gym",
          role: "custom",
          status: "active",
          sites: [],
          customRole: {
            id: "00000000-0000-4000-8000-0000000000aa",
            name: "Front desk",
            permissions: ["members.read"],
          },
        },
      ],
      platformAdmin: false,
    },
    fallbackUser,
  );
  assert.equal(context?.organizations[0]?.role, "custom");
  assert.notEqual(context?.organizations[0]?.role, "manager");
  assert.deepEqual(context?.organizations[0]?.customRole, {
    id: "00000000-0000-4000-8000-0000000000aa",
    name: "Front desk",
    permissions: ["members.read"],
  });
});

test("a malformed custom role invalidates the payload instead of dropping role detail", () => {
  const fallbackUser = { id: "user-1" };
  const base = (customRole) => ({
    user: { id: "user-1" },
    organizations: [
      {
        id: "00000000-0000-4000-8000-000000000001",
        name: "Custom gym",
        role: "custom",
        status: "active",
        sites: [],
        ...(customRole === undefined ? {} : { customRole }),
      },
    ],
    platformAdmin: false,
  });
  assert.equal(normalizeContext(base(undefined), fallbackUser), null, "custom role without detail");
  for (const bad of [
    { id: "not-a-uuid", name: "Front desk", permissions: [] },
    { id: "00000000-0000-4000-8000-0000000000aa", name: "   ", permissions: [] },
    { id: "00000000-0000-4000-8000-0000000000aa", name: "Front desk", permissions: "members.read" },
    { id: "00000000-0000-4000-8000-0000000000aa", name: "Front desk", permissions: ["members.read", "members.read"] },
    { id: "00000000-0000-4000-8000-0000000000aa", name: "Front desk", permissions: [""] },
  ]) {
    assert.equal(normalizeContext(base(bad), fallbackUser), null);
  }
});

test("a legacy role carrying customRole detail is rejected rather than silently accepted", () => {
  const context = normalizeContext(
    {
      user: { id: "user-1" },
      organizations: [
        {
          id: "00000000-0000-4000-8000-000000000001",
          name: "Owned",
          role: "owner",
          status: "active",
          sites: [],
          customRole: {
            id: "00000000-0000-4000-8000-0000000000aa",
            name: "Front desk",
            permissions: [],
          },
        },
      ],
      platformAdmin: false,
    },
    { id: "user-1" },
  );
  assert.equal(context, null);
});

test("a 200 body that is not JSON is unavailable, not a valid context", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () => new Response("<html>hi</html>", { status: 200 }));
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

/*
 * Direct coverage of `getMeContext()` — the exact function every page calls.
 * `getMeContextForAuth` alone left the entry point unproven: under the
 * type-stripping runner its default auth import could not resolve, so the real
 * function silently answered `{ reason: "unavailable" }` for reasons that had
 * nothing to do with the visitor. The `resolveAuth`/`fetcher` seam makes that
 * class of fault impossible to mistake for a genuine result.
 */

const platformAdminPayload = (platformAdmin) => ({
  user: { id: "user-1", email: "owner@example.com" },
  organizations: [
    {
      id: "00000000-0000-4000-8000-000000000001",
      name: "Gymtrack DEV Test Gym",
      role: "OWNER",
      status: "active",
      sites: [{ id: "site-1", name: "Main DEV Site", timezone: "Africa/Casablanca" }],
    },
  ],
  platformAdmin,
});

test("getMeContext with injected auth and fetcher returns the normalized context", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async (url, init) => {
        assert.equal(url, `${API_URL}/v1/me/context`);
        assert.equal(init.headers.Authorization, "Bearer supabase-jwt");
        return Response.json(platformAdminPayload(false));
      },
    });
    assert.equal(result.ok, true);
    assert.equal(result.context.platformAdmin, false);
    assert.equal(result.context.organizations.length, 1);
    assert.equal(result.context.organizations[0].status, "active");
  });
});

test("getMeContext preserves an authenticated Platform Admin capability", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => Response.json(platformAdminPayload(true)),
    });
    assert.equal(result.ok, true);
    assert.equal(result.context.platformAdmin, true);
  });
});

test("getMeContext preserves an authenticated non-Platform-Admin capability", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => Response.json(platformAdminPayload(false)),
    });
    assert.equal(result.ok, true);
    assert.equal(result.context.platformAdmin, false);
  });
});

test("getMeContext reports a missing session or token as unauthenticated", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    for (const resolved of [
      { user: null, accessToken: null },
      { user: auth.user, accessToken: null },
      { user: null, accessToken: "supabase-jwt" },
    ]) {
      let called = false;
      const result = await getMeContext({
        resolveAuth: async () => resolved,
        fetcher: async () => {
          called = true;
          return Response.json(platformAdminPayload(false));
        },
      });
      assert.deepEqual(result, { ok: false, reason: "unauthenticated" });
      assert.equal(called, false, "an unauthenticated result must not reach the API");
    }
  });
});

test("a throwing auth resolver is unavailable, never unauthenticated", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => {
        throw new Error("module resolution fault");
      },
      fetcher: async () => Response.json(platformAdminPayload(false)),
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

test("an unavailable auth snapshot stays unavailable through the context entry point", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    let called = false;
    const result = await getMeContext({
      resolveAuth: async () => ({ user: null, accessToken: null, failure: "unavailable" }),
      fetcher: async () => {
        called = true;
        return Response.json(platformAdminPayload(false));
      },
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
    assert.equal(called, false);
  });
});

test("context identity must match the verified session identity", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => Response.json({
        ...platformAdminPayload(false),
        user: { id: "00000000-0000-4000-8000-000000000099", email: "owner@example.com" },
      }),
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

test("malformed organization collections and entries fail closed", () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  for (const organizations of [
    undefined,
    {},
    [null],
    [{ id: "bad-uuid", role: "owner", status: "active", sites: [] }],
    [{ id: "00000000-0000-4000-8000-000000000001", role: "admin", status: "active", sites: [] }],
    [{ id: "00000000-0000-4000-8000-000000000001", role: "owner", status: "unknown", sites: [] }],
  ]) {
    assert.equal(normalizeContext({
      user: fallbackUser,
      organizations,
      platformAdmin: false,
    }, fallbackUser), null);
  }
});

test("site context requires a valid timezone and complete, unique site collection", () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  const validSite = { id: "site-1", name: "Rabat", timezone: "Africa/Casablanca" };
  const organization = {
    id: "00000000-0000-4000-8000-000000000001",
    name: "Gym",
    role: "manager",
    status: "active",
    sites: [validSite],
  };
  const payload = (sites) => ({
    user: fallbackUser,
    organizations: [{ ...organization, sites }],
    platformAdmin: false,
  });

  assert.deepEqual(
    normalizeContext(payload([validSite]), fallbackUser)?.organizations[0]?.sites,
    [validSite],
  );
  assert.equal(
    normalizeContext(payload([{ ...validSite, id: "site-from-context-dto" }]), fallbackUser)
      ?.organizations[0]?.sites[0]?.id,
    "site-from-context-dto",
    "the API DTO defines site IDs as nonempty strings",
  );
  for (const sites of [
    [{ id: "site-1", name: "Rabat" }],
    [{ ...validSite, timezone: "Mars/Olympus" }],
    [{ ...validSite, timezone: "+01:00" }],
    [{ ...validSite, timezone: " Africa/Casablanca " }],
    [validSite, validSite],
    null,
    {},
  ]) {
    assert.equal(normalizeContext(payload(sites), fallbackUser), null,
      `malformed site collection must invalidate context: ${JSON.stringify(sites)}`);
  }
});

test("an injected API network failure is unavailable", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => {
        throw new Error("network unreachable");
      },
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

test("a malformed platformAdmin capability through the entry point is unavailable", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    for (const platformAdmin of [null, "true", "false", 1, 0, {}, [], undefined]) {
      const result = await getMeContext({
        resolveAuth: async () => auth,
        fetcher: async () => Response.json(platformAdminPayload(platformAdmin)),
      });
      assert.deepEqual(
        result,
        { ok: false, reason: "unavailable" },
        `platformAdmin=${JSON.stringify(platformAdmin)} must fail closed`,
      );
    }
  });
});

test("a missing platformAdmin capability is unavailable, not a non-admin conclusion", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const payload = platformAdminPayload(false);
    delete payload.platformAdmin;
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => Response.json(payload),
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

test("getMeContext accepts a valid 200 with zero organizations", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () =>
        Response.json({
          user: { id: "user-1", email: "owner@example.com" },
          organizations: [],
          platformAdmin: false,
        }),
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.context.organizations, []);
    assert.equal(result.context.platformAdmin, false);
  });
});

test("getMeContext maps a 403 to forbidden and a 401 to unauthenticated", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    for (const [status, reason] of [
      [401, "unauthenticated"],
      [403, "forbidden"],
      [503, "unavailable"],
    ]) {
      const result = await getMeContext({
        resolveAuth: async () => auth,
        fetcher: async () => new Response("", { status }),
      });
      assert.deepEqual(result, status === 401
        ? { ok: false, reason, reauthenticate: true }
        : { ok: false, reason });
    }
  });
});

test("getMeContext is unavailable when the API base URL is not configured", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    const result = await getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => Response.json(platformAdminPayload(false)),
    });
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
});

test("context preserves only allowlisted gate codes on authentication failures", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    for (const code of [
      "PASSWORD_CHANGE_REQUIRED",
      "PASSWORD_CHANGE_EXPIRED",
      "CREDENTIAL_REVOKED",
      "SESSION_INVALIDATED",
      "ORGANIZATION_SETUP_REQUIRED",
    ]) {
      const response = () => Response.json({ code }, { status: 403 });
      assert.deepEqual(await getMeContextForAuth(auth, async () => response()), {
        ok: false, reason: "forbidden", code,
      });
    }
    const invalidated = () => Response.json({ code: "SESSION_INVALIDATED" }, { status: 401 });
    assert.deepEqual(await getMeContextForAuth(auth, async () => invalidated()), {
      ok: false, reason: "unauthenticated", code: "SESSION_INVALIDATED",
    });
    const unknown = () => Response.json({ code: "UNKNOWN" }, { status: 403 });
    assert.deepEqual(await getMeContextForAuth(auth, async () => unknown()), {
      ok: false, reason: "forbidden",
    });
  });
});

test("workspace announcement summary is validated without rejecting the workspace", () => {
  const important = { id: "a1", priority: "important", title: "Fermeture", body: "Vendredi", publishedAt: "2026-12-17T08:00:00+00:00", read: false };
  assert.deepEqual(normalizeWorkspaceAnnouncementSummary({ total: 2, unread: 1, importantAnnouncement: important, refreshAfterMs: 1500 }),
    { total: 2, unread: 1, important, refreshAfterMs: 1500 });
  assert.deepEqual(normalizeWorkspaceAnnouncementSummary({ total: 1, unread: 0, importantAnnouncement: { ...important, read: null } }),
    { total: 1, unread: 0, important: { ...important, read: null }, refreshAfterMs: null });
  assert.deepEqual(normalizeWorkspaceAnnouncementSummary({ total: 0, unread: 0, importantAnnouncement: null }),
    { total: 0, unread: 0, important: null, refreshAfterMs: null });
  assert.equal(normalizeWorkspaceAnnouncementSummary({ total: 0, unread: 0, unreadNotifications: 4, importantAnnouncement: null }).unreadNotifications, 4);
  assert.equal(normalizeWorkspaceAnnouncementSummary(null), null);
  for (const invalid of [
    undefined,
    { total: -1, unread: 0, importantAnnouncement: null },
    { total: 1.5, unread: 0, importantAnnouncement: null },
    { total: 0, unread: 0, importantAnnouncement: important },
    { total: 1, unread: 1, importantAnnouncement: { ...important, priority: "normal" } },
    { total: 1, unread: 1, importantAnnouncement: { ...important, publishedAt: "2026-11-31T08:00:00+00:00" } },
    { total: 1, unread: 1, importantAnnouncement: { ...important, title: " " } },
    { total: 1, unread: 1, importantAnnouncement: { ...important, read: undefined } },
    { total: 1, unread: 1, importantAnnouncement: { ...important, read: "false" } },
    { total: 1, importantAnnouncement: null },
    { total: 1, unread: 2, importantAnnouncement: null },
    { total: 1, unread: 1, unreadNotifications: -1, importantAnnouncement: null },
    { total: 1, unread: -1, importantAnnouncement: null },
    { total: 1, unread: "1", importantAnnouncement: null },
    { total: 1, unread: 1, importantAnnouncement: null, refreshAfterMs: 0 },
    { total: 1, unread: 1 },
  ]) {
    assert.equal(normalizeWorkspaceAnnouncementSummary(invalid), undefined);
  }

  const organization = {
    id: "00000000-0000-4000-8000-000000000001", name: "Atlas", role: "owner", status: "active",
    sites: [], cashPinRequired: false, hasCashPin: true,
  };
  const base = { user: { id: "user-1" }, organization, organizationCount: 1, platformAdmin: false };
  const withSummary = normalizeSelectedWorkspace({ ...base, announcementSummary: { total: 1, unread: 1, importantAnnouncement: null } }, auth.user, organization.id);
  assert.deepEqual(withSummary?.announcementSummary, { total: 1, unread: 1, important: null, refreshAfterMs: null });
  const withheld = normalizeSelectedWorkspace({ ...base, announcementSummary: null }, auth.user, organization.id);
  assert.equal(withheld?.announcementSummary, null);
  const malformed = normalizeSelectedWorkspace({ ...base, announcementSummary: { total: "1" } }, auth.user, organization.id);
  assert.ok(malformed);
  assert.equal("announcementSummary" in malformed, false);
  const legacy = normalizeSelectedWorkspace(base, auth.user, organization.id);
  assert.equal("announcementSummary" in legacy, false);
  assert.equal("accessFingerprint" in legacy, false);
  const fingerprint = "Ab-_".repeat(10) + "xyz";
  assert.equal(normalizeSelectedWorkspace({ ...base, accessFingerprint: fingerprint }, auth.user, organization.id)?.accessFingerprint, fingerprint);
  for (const invalid of ["short", fingerprint + "a", fingerprint.slice(0, 42) + "=", 43, null]) {
    const parsed = normalizeSelectedWorkspace({ ...base, accessFingerprint: invalid }, auth.user, organization.id);
    assert.ok(parsed, "a malformed fingerprint keeps the workspace");
    assert.equal("accessFingerprint" in parsed, false, "and falls back to the safe reload");
  }
});

test("site timezone validation reuses the last supported zone and rejects bad input", (t) => {
  assert.equal(isSupportedSiteTimezone("UTC"), true);
  const Native = Intl.DateTimeFormat;
  let constructions = 0;
  t.mock.method(Intl, "DateTimeFormat", function (...args) {
    constructions++;
    return new Native(...args);
  });
  for (const zone of ["Pacific/Tahiti", "UTC"]) {
    for (let i = 0; i < 25; i++) assert.equal(isSupportedSiteTimezone(zone), true);
  }
  assert.equal(constructions, 2);
  assert.equal(isSupportedSiteTimezone("Mars/Olympus"), false);
  assert.equal(isSupportedSiteTimezone("Mars/Olympus"), false);
  assert.equal(isSupportedSiteTimezone("+01:00"), false);
  assert.equal(isSupportedSiteTimezone("UTC"), true);
});
