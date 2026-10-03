import test from "node:test";
import assert from "node:assert/strict";

import { acceptInvitation, invitationFailureFor, resolveInvitation } from "./bridge.ts";
import {
  INVITATION_ACCEPT_PATH,
  INVITATION_RESOLVE_PATH,
  isInvitationAcceptStatus,
  isInvitationResolveStatus,
  parseAcceptedMembership,
  parseResolvedInvitation,
  relayHttpStatusFor,
} from "./contract.ts";

const TOKEN = "m".repeat(43);
const ACCESS_TOKEN = "supabase-jwt-sentinel";
const BYPASS_SECRET = "vercel-bypass-sentinel";

const RESOLVE_PAYLOAD = {
  organization: { id: "org-1", name: "Atlas Gym", status: "provisioning" },
  targetEmail: "new.owner@example.com",
  targetRole: "owner",
  expiresAt: "2026-12-01T10:00:00.000Z",
};

const ACCEPT_PAYLOAD = { organizationId: "org-1", membershipId: "mem-1", role: "owner" };

const resolveAuth = async () => ({ user: { id: "user-1", email: "new.owner@example.com" }, accessToken: ACCESS_TOKEN });

async function withApiEnv(env, fn) {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  const set = (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  set("NEXT_PUBLIC_API_URL", env.NEXT_PUBLIC_API_URL);
  set("GYMTRACK_API_PROTECTION_BYPASS_SECRET", env.GYMTRACK_API_PROTECTION_BYPASS_SECRET);
  try {
    return await fn();
  } finally {
    set("NEXT_PUBLIC_API_URL", previousApiUrl);
    set("GYMTRACK_API_PROTECTION_BYPASS_SECRET", previousBypass);
  }
}

function jsonResponse(payload, status = 200) {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { "content-type": "application/json" },
  });
}

test("resolve posts exactly { token } to the resolve endpoint, with the Bearer forwarded", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      let seen;
      const result = await resolveInvitation(TOKEN, {
        resolveAuth,
        fetcher: async (url, init) => {
          seen = { url, init };
          return jsonResponse(RESOLVE_PAYLOAD);
        },
      });

      assert.equal(seen.url, `https://api.example.test${INVITATION_RESOLVE_PATH}`);
      assert.equal(seen.init.method, "POST");
      assert.equal(seen.init.cache, "no-store");
      assert.equal(seen.init.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
      assert.deepEqual(Object.keys(JSON.parse(seen.init.body)), ["token"]);
      assert.deepEqual(JSON.parse(seen.init.body), { token: TOKEN });

      assert.deepEqual(result, { status: "resolved", invitation: parseResolvedInvitation(RESOLVE_PAYLOAD) });
    },
  );
});

test("accept posts exactly { token } to the accept endpoint", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let seen;
    const result = await acceptInvitation(TOKEN, {
      resolveAuth,
      fetcher: async (url, init) => {
        seen = { url, init };
        return jsonResponse(ACCEPT_PAYLOAD);
      },
    });
    assert.equal(seen.url, `https://api.example.test${INVITATION_ACCEPT_PATH}`);
    assert.deepEqual(JSON.parse(seen.init.body), { token: TOKEN });
    assert.deepEqual(result, { status: "accepted", membership: ACCEPT_PAYLOAD });
  });
});

test("the token never appears in the request URL, on either endpoint", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const urls = [];
    const fetcher = async (url) => {
      urls.push(url);
      return jsonResponse(RESOLVE_PAYLOAD);
    };
    await resolveInvitation(TOKEN, { resolveAuth, fetcher });
    await acceptInvitation(TOKEN, { resolveAuth, fetcher });
    for (const url of urls) {
      assert.equal(url.includes(TOKEN), false, url);
      assert.equal(url.includes("?"), false, url);
      assert.equal(url.includes("token"), false, url);
    }
  });
});

test("the Vercel bypass is attached server-side and never appears in the result", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      let seen;
      const result = await resolveInvitation(TOKEN, {
        resolveAuth,
        fetcher: async (url, init) => {
          seen = init;
          return jsonResponse(RESOLVE_PAYLOAD);
        },
      });
      assert.equal(seen.headers["x-vercel-protection-bypass"], BYPASS_SECRET);
      assert.equal(JSON.stringify(result).includes(BYPASS_SECRET), false);
      assert.equal(JSON.stringify(result).includes(ACCESS_TOKEN), false);
      assert.equal(JSON.stringify(result).includes(TOKEN), false);
    },
  );
});

test("error codes map to the invitation failure vocabulary and the status is preserved", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const cases = [
      [400, { code: "INVITATION_INVALID", message: "no" }, "invalid"],
      [403, { code: "ACCOUNT_UNCONFIRMED", message: "no" }, "account-unconfirmed"],
      [401, { code: "AUTH_UNCONFIRMED", message: "no" }, "unauthenticated"],
      [401, { message: "no" }, "unauthenticated"],
      [503, { message: "down" }, "unavailable"],
      [500, { message: "boom" }, "unavailable"],
      [400, { message: "Only token is supported" }, "failed"],
      [403, { code: "FORBIDDEN_OTHER", message: "no" }, "failed"],
      [418, { message: "teapot" }, "failed"],
    ];
    for (const [status, payload, expected] of cases) {
      const result = await resolveInvitation(TOKEN, {
        resolveAuth,
        fetcher: async () => jsonResponse(payload, status),
      });
      assert.deepEqual(result, { status: expected }, `status ${status} code ${payload.code ?? "-"}`);
    }
  });
});

test("network failure and missing configuration are unavailable, never invalid", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const thrown = await resolveInvitation(TOKEN, {
      resolveAuth,
      fetcher: async () => {
        throw new Error("ECONNREFUSED");
      },
    });
    assert.deepEqual(thrown, { status: "unavailable" });
  });
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    const unconfigured = await resolveInvitation(TOKEN, {
      resolveAuth,
      fetcher: async () => jsonResponse(RESOLVE_PAYLOAD),
    });
    assert.deepEqual(unconfigured, { status: "unavailable" });
  });
});

test("a missing verified session is unauthenticated and skips the request", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    const result = await resolveInvitation(TOKEN, {
      resolveAuth: async () => ({ user: null, accessToken: null }),
      fetcher: async () => {
        called = true;
        return jsonResponse(RESOLVE_PAYLOAD);
      },
    });
    assert.deepEqual(result, { status: "unauthenticated" });
    assert.equal(called, false);
  });
});

test("a 401 during acceptance is unauthenticated, so the pending token is preserved", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await acceptInvitation(TOKEN, {
      resolveAuth,
      fetcher: async () => new Response("", { status: 401 }),
    });
    assert.deepEqual(result, { status: "unauthenticated" });
  });
});

test("a malformed or unusable success payload is a generic failure, never fabricated data", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const payloads = [
      null,
      {},
      { organization: null },
      { organization: { id: "org-1" } },
      { organization: { id: "org-1", name: "Gym", status: "deleting" }, targetRole: "owner", expiresAt: "x" },
      { organization: { id: "org-1", name: "Gym", status: "active" } },
      { organization: { id: "org-1", name: "Gym", status: "active" }, targetRole: "owner" },
      { organization: { id: 5, name: "Gym", status: "active" }, targetRole: "owner", expiresAt: "x" },
    ];
    for (const payload of payloads) {
      const result = await resolveInvitation(TOKEN, {
        resolveAuth,
        fetcher: async () => jsonResponse(payload),
      });
      assert.deepEqual(result, { status: "failed" }, JSON.stringify(payload));
      assert.equal(JSON.stringify(result).includes(TOKEN), false);
    }

    for (const payload of [null, {}, { organizationId: "org-1" }, { role: "owner" }]) {
      const result = await acceptInvitation(TOKEN, {
        resolveAuth,
        fetcher: async () => jsonResponse(payload),
      });
      assert.deepEqual(result, { status: "failed" }, JSON.stringify(payload));
    }
  });
});

test("a 200 body that is not JSON is unavailable, and never a fabricated verdict", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await resolveInvitation(TOKEN, {
      resolveAuth,
      fetcher: async () => new Response("<html>gateway</html>", { status: 200 }),
    });
    assert.deepEqual(result, { status: "unavailable" });
  });
});

test("targetEmail stays null when the backend does not supply it (never inferred)", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const payload = { ...RESOLVE_PAYLOAD };
    delete payload.targetEmail;
    const result = await resolveInvitation(TOKEN, {
      resolveAuth,
      fetcher: async () => jsonResponse(payload),
    });
    assert.equal(result.status, "resolved");
    if (result.status === "resolved") assert.equal(result.invitation.targetEmail, null);
  });
});

test("parseResolvedInvitation keeps backend values verbatim", () => {
  const parsed = parseResolvedInvitation(RESOLVE_PAYLOAD);
  assert.deepEqual(parsed, {
    organization: { id: "org-1", name: "Atlas Gym", status: "provisioning" },
    targetEmail: "new.owner@example.com",
    targetRole: "owner",
    expiresAt: "2026-12-01T10:00:00.000Z",
  });
  assert.equal(parseResolvedInvitation([RESOLVE_PAYLOAD]), null);
  assert.equal(parseAcceptedMembership([]), null);
  assert.deepEqual(parseAcceptedMembership(ACCEPT_PAYLOAD), ACCEPT_PAYLOAD);
});

test("invitationFailureFor distinguishes transport kinds from application codes", () => {
  assert.equal(invitationFailureFor({ kind: "unavailable", status: 403, code: "ACCOUNT_UNCONFIRMED" }), "account-unconfirmed");
  assert.equal(invitationFailureFor({ kind: "unavailable", status: 400, code: "INVITATION_INVALID" }), "invalid");
  assert.equal(invitationFailureFor({ kind: "unauthenticated", status: 401 }), "unauthenticated");
  assert.equal(invitationFailureFor({ kind: "unconfigured", status: 503 }), "unavailable");
  assert.equal(invitationFailureFor({ kind: "unavailable", status: 0 }), "unavailable");
  assert.equal(invitationFailureFor({ kind: "unavailable", status: 502 }), "unavailable");
  assert.equal(invitationFailureFor({ kind: "unavailable", status: 400 }), "failed");
});

test("relay HTTP statuses separate terminal verdicts from infrastructure problems", () => {
  assert.equal(relayHttpStatusFor("resolved"), 200);
  assert.equal(relayHttpStatusFor("accepted"), 200);
  assert.equal(relayHttpStatusFor("unauthenticated"), 401);
  assert.equal(relayHttpStatusFor("account-unconfirmed"), 403);
  assert.equal(relayHttpStatusFor("invalid"), 400);
  assert.equal(relayHttpStatusFor("unavailable"), 503);
  assert.equal(relayHttpStatusFor("failed"), 502);
});

test("endpoint status guards reject the other endpoint's status and unknown values", () => {
  assert.equal(isInvitationResolveStatus("resolved"), true);
  assert.equal(isInvitationResolveStatus("accepted"), false);
  assert.equal(isInvitationAcceptStatus("accepted"), true);
  assert.equal(isInvitationAcceptStatus("resolved"), false);
  for (const guard of [isInvitationResolveStatus, isInvitationAcceptStatus]) {
    for (const bad of [undefined, null, "", 0, {}, [], "RESOLVED", "constructor", "__proto__"]) {
      assert.equal(guard(bad), false, String(bad));
    }
  }
});
