import test from "node:test";
import assert from "node:assert/strict";
import { buildApiHeaders, getMeContextForAuth } from "./me-context.ts";

const auth = {
  user: { id: "user-1", email: "owner@example.com" },
  accessToken: "supabase-jwt",
};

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
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  process.env.NEXT_PUBLIC_API_URL = "https://api.example.test///";
  delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  try {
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
  } finally {
    if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;
    if (previousBypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
    else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = previousBypass;
  }
});

test("200 owner context is normalized without exposing the bypass value", async () => {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  const secret = "server-only-bypass-sentinel";
  process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";
  process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = secret;
  try {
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
          sites: [{ id: "site-1", name: "Main DEV Site" }],
        }],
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
          sites: [{ id: "site-1", name: "Main DEV Site", isActive: true }],
        }],
      },
    });
    assert.equal(JSON.stringify(result).includes(secret), false);
  } finally {
    if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;
    if (previousBypass === undefined) delete process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
    else process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET = previousBypass;
  }
});

test("organization lifecycle status is preserved and unknown status is rejected", async () => {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  process.env.NEXT_PUBLIC_API_URL = "https://api.example.test";
  try {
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
      }),
    );
    assert.equal(unknown.ok, true);
    if (unknown.ok) assert.deepEqual(unknown.context.organizations, []);
  } finally {
    if (previousApiUrl === undefined) delete process.env.NEXT_PUBLIC_API_URL;
    else process.env.NEXT_PUBLIC_API_URL = previousApiUrl;
  }
});
