import test from "node:test";
import assert from "node:assert/strict";
import {
  buildApiHeaders,
  getMeContext,
  getMeContextForAuth,
  normalizeContext,
  normalizePlatformAdmin,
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
      assert.deepEqual(result, { ok: false, reason });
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
            id: "org-1",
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
            id: "org-1",
            name: "Gymtrack DEV Test Gym",
            role: "owner",
            status: "active",
            sites: [{ id: "site-1", name: "Main DEV Site", timezone: "Africa/Casablanca" }],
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
          id: "org-1",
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

test("organization lifecycle status is preserved and unknown status is rejected", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () =>
      Response.json({
        user: { id: "user-1", email: "owner@example.com" },
        organizations: [{
          id: "org-1",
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
          id: "org-1",
          name: "New Gym",
          role: "owner",
          status: "provisioning",
          sites: [],
        }],
        platformAdmin: false,
      },
    });

    for (const status of ["active", "suspended"]) {
      const lifecycle = await getMeContextForAuth(auth, async () =>
        Response.json({
          user: { id: "user-1", email: "owner@example.com" },
          organizations: [{
            id: "org-1",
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
          id: "org-2",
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
        { id: "org-1", name: "Owned", role: "OWNER", status: "active", sites: [] },
        { id: "org-2", name: "Managed", role: "Manager", status: "active", sites: [] },

      ],
      platformAdmin: true,
    },
    fallbackUser,
  );
  assert.equal(context.platformAdmin, true);
  assert.ok(context);
  assert.deepEqual(context.organizations.map((org) => org.role), ["owner", "manager"]);
  assert.deepEqual(context.organizations.map((org) => org.name), ["Owned", "Managed"]);
  assert.equal(normalizeContext({
    user: { id: "user-1", email: "owner@example.com" },
    organizations: [{ id: "org-3", name: "Bad role", role: "admin", status: "active", sites: [] }],
    platformAdmin: true,
  }, fallbackUser), null, "unknown roles invalidate the entire context");
});


test("site timezone and malformed organization/site data fail closed", async () => {
  const fallbackUser = { id: "user-1", email: "owner@example.com" };
  const validSite = { id: "site-1", name: "Rabat", timezone: "Africa/Casablanca" };
  const validOrg = { id: "org-1", name: "Gym", role: "manager", status: "active", sites: [validSite] };
  const payload = (organizations) => ({ user: fallbackUser, organizations, platformAdmin: false });

  assert.deepEqual(normalizeContext(payload([validOrg]), fallbackUser)?.organizations[0]?.sites, [validSite]);
  assert.deepEqual(normalizeContext(payload([{ ...validOrg, sites: [] }]), fallbackUser)?.organizations[0]?.sites, []);
  assert.deepEqual(normalizeContext(payload([{ ...validOrg, sites: [{ ...validSite, timezone: "UTC" }] }]), fallbackUser)?.organizations[0]?.sites,
    [{ ...validSite, timezone: "UTC" }]);

  const paddedNames = normalizeContext(payload([{
    ...validOrg,
    name: " Gym ",
    sites: [{ ...validSite, name: " Rabat " }],
  }]), fallbackUser);
  assert.equal(paddedNames?.organizations[0]?.name, " Gym ");
  assert.equal(paddedNames?.organizations[0]?.sites[0]?.name, " Rabat ");

  const badSites = [
    { id: "site-1", name: "Rabat" },
    { id: "site-1", name: "Rabat", timezone: "" },
    { id: "site-1", name: "Rabat", timezone: "Mars/Olympus" },
    { id: "site-1", name: "Rabat", timezone: "+01:00" },
    { id: "site-1", name: "Rabat", timezone: " Africa/Casablanca " },
    { id: "", name: "Rabat", timezone: "UTC" },
    { id: " site-1", name: "Rabat", timezone: "UTC" },
    { id: "site-1", name: "", timezone: "UTC" },
    null,
    [],
  ];
  for (const site of badSites) {
    assert.equal(normalizeContext(payload([{ ...validOrg, sites: [site] }]), fallbackUser), null,
      `malformed site must invalidate context: ${JSON.stringify(site)}`);
  }

  const badOrgs = [
    { ...validOrg, sites: null },
    { ...validOrg, sites: {} },
    { ...validOrg, sites: [validSite, validSite] },
    { ...validOrg, status: "removed" },
    { ...validOrg, role: "admin" },
    { ...validOrg, name: "" },
    { ...validOrg, id: "" },
    { ...validOrg, id: " org-1" },
    null,
    [],
  ];
  for (const org of badOrgs) {
    assert.equal(normalizeContext(payload([validOrg, org]), fallbackUser), null,
      `malformed organization must invalidate context: ${JSON.stringify(org)}`);
  }
  assert.equal(normalizeContext(payload([validOrg, validOrg]), fallbackUser), null, "duplicate organizations are invalid");
  assert.equal(normalizeContext({ user: fallbackUser, orgs: [validOrg], platformAdmin: false }, fallbackUser), null,
    "unsupported collection aliases must not silently replace the public contract");

  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const result = await getMeContextForAuth(auth, async () =>
      Response.json(payload([{ ...validOrg, sites: [badSites[0]] }])));
    assert.deepEqual(result, { ok: false, reason: "unavailable" });
  });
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
      id: "org-1",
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

test("each fresh context request reflects assignment and staff-membership changes", async () => {
  const responses = [
    {
      organizations: [{
        id: "org-1", name: "Gym", role: "manager", status: "active",
        sites: [{ id: "site-1", name: "Rabat", timezone: "Africa/Casablanca" }],
      }],
    },
    {
      organizations: [{
        id: "org-1", name: "Gym", role: "manager", status: "suspended", sites: [],
      }],
    },
    {
      organizations: [{
        id: "org-1", name: "Gym", role: "manager", status: "active",
        sites: [{ id: "site-1", name: "Rabat", timezone: "Africa/Casablanca" }],
      }],
    },
    { organizations: [] },
  ];
  let requestCount = 0;

  await withApiEnv({ NEXT_PUBLIC_API_URL: API_URL }, async () => {
    const readContext = () => getMeContext({
      resolveAuth: async () => auth,
      fetcher: async () => {
        const response = responses[requestCount++];
        assert.ok(response, "the test should issue exactly four context requests");
        return Response.json({
          user: { id: "user-1", email: "owner@example.com" },
          ...response,
          platformAdmin: false,
        });
      },
    });

    const assigned = await readContext();
    const suspended = await readContext();
    const restored = await readContext();
    const revoked = await readContext();

    assert.equal(assigned.ok, true);
    if (assigned.ok) assert.deepEqual(assigned.context.organizations[0]?.sites.map(({ id }) => id), ["site-1"]);
    assert.equal(suspended.ok, true);
    if (suspended.ok) {
      assert.equal(suspended.context.organizations[0]?.status, "suspended");
      assert.deepEqual(suspended.context.organizations[0]?.sites, []);
    }
    assert.equal(restored.ok, true);
    if (restored.ok) assert.deepEqual(restored.context.organizations[0]?.sites.map(({ id }) => id), ["site-1"]);
    assert.equal(revoked.ok, true);
    if (revoked.ok) assert.deepEqual(revoked.context.organizations, []);
    assert.equal(requestCount, responses.length);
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
      assert.deepEqual(result, { ok: false, reason });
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
