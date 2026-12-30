import test from "node:test";
import { createHmac } from "node:crypto";
import { channel } from "node:diagnostics_channel";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";

import {
  API_URL_UNCONFIGURED_CODE,
  GymtrackApiError,
  MALFORMED_RESPONSE_CODE,
  NETWORK_FAILURE_CODE,
  NO_SESSION_CODE,
  REQUEST_CANCELLED_CODE,
  PUBLIC_DEMO_REQUEST_PATH,
  requestGymtrackPublicApi,
  sanitizeApiErrorCode,
  tryRequestGymtrackApi,
  tryRequestGymtrackDeadlineCsv,
  tryRequestGymtrackGymExport,
  tryRequestGymtrackImportConfirmDraft,
  tryRequestGymtrackImportContinueDraft,
  tryRequestGymtrackImportRefusedCsv,
  tryRequestGymtrackImportResult,
  tryRequestGymtrackImportUndoDraft,
  tryRequestGymtrackImportUndoPreview,
  tryRequestGymtrackPhoto,
  VERCEL_PROTECTION_BYPASS_HEADER,
} from "./server-api.ts";

const TOKEN = "a".repeat(43);
const BYPASS_SECRET = "vercel-bypass-sentinel-value";
const ACCESS_TOKEN = "supabase-jwt-sentinel";

async function withApiEnv(env, fn) {
  const previousApiUrl = process.env.NEXT_PUBLIC_API_URL;
  const previousKey = process.env.GYMTRACK_TRACE_SIGNING_KEY;
  const previousBypass = process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET;
  const set = (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  set("GYMTRACK_TRACE_SIGNING_KEY", env.GYMTRACK_TRACE_SIGNING_KEY);
  set("NEXT_PUBLIC_API_URL", env.NEXT_PUBLIC_API_URL);
  set("GYMTRACK_API_PROTECTION_BYPASS_SECRET", env.GYMTRACK_API_PROTECTION_BYPASS_SECRET);
  try {
    return await fn();
  } finally {
    set("GYMTRACK_TRACE_SIGNING_KEY", previousKey);
    set("NEXT_PUBLIC_API_URL", previousApiUrl);
    set("GYMTRACK_API_PROTECTION_BYPASS_SECRET", previousBypass);
  }
}

const authenticated = async () => ({
  user: { id: "user-1", email: "owner@example.com" },
  accessToken: ACCESS_TOKEN,
});

/** Capture every console/stderr write made while `fn` runs. */
async function captureOutput(fn) {
  const captured = [];
  const methods = ["log", "info", "warn", "error", "debug", "trace"];
  const originals = {};
  for (const method of methods) {
    originals[method] = console[method];
    console[method] = (...args) => captured.push({ method, args });
  }
  const originalWrite = process.stderr.write.bind(process.stderr);
  const originalOut = process.stdout.write.bind(process.stdout);
  process.stderr.write = (chunk, ...rest) => {
    captured.push({ method: "stderr", args: [chunk, ...rest] });
    return true;
  };
  process.stdout.write = (chunk, ...rest) => {
    captured.push({ method: "stdout", args: [chunk, ...rest] });
    return true;
  };
  try {
    return { result: await fn(), captured };
  } finally {
    for (const method of methods) console[method] = originals[method];
    process.stderr.write = originalWrite;
    process.stdout.write = originalOut;
  }
}

test("bearer token and server-only bypass are added; nothing else leaks into the request", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      let seen;
      const result = await tryRequestGymtrackApi("/v1/me/context", {
        resolveAuth: authenticated,
        fetcher: async (url, init) => {
          seen = { url, init };
          return Response.json({ ok: true });
        },
      });
      assert.equal(result.ok, true);
      assert.equal(seen.url, "https://api.example.test/v1/me/context");
      assert.equal(seen.init.method, "GET");
      assert.equal(seen.init.cache, "no-store");
      assert.equal(seen.init.headers.Authorization, `Bearer ${ACCESS_TOKEN}`);
      assert.equal(seen.init.headers[VERCEL_PROTECTION_BYPASS_HEADER], BYPASS_SECRET);
      assert.equal(seen.init.body, undefined, "GET must not carry a body");
    },
  );
});

test("signed context tracing uses only server-generated identifiers", async (t) => {
  const timings = [];
  const collect = (message) => timings.push(message);
  const diagnostics = channel("gymtrack.web.api");
  diagnostics.subscribe(collect);
  t.after(() => diagnostics.unsubscribe(collect));
  const key = "test-only-signing-key".repeat(2);
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_TRACE_SIGNING_KEY: key }, async () => {
    let headers;
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async (_, init) => {
        headers = init.headers;
        return Response.json({});
      },
    });
    assert.equal(result.ok, true);
    assert.equal(headers["x-gymtrack-caller"], "web.context");
    assert.match(headers.traceparent, /^00-[a-f0-9]{32}-[a-f0-9]{16}-00$/);
    const [time, signature] = headers["x-gymtrack-trace-signature"].split(".");
    assert.equal(signature, createHmac("sha256", key).update(`${time}.web.context.${headers.traceparent}`).digest("hex"));
    assert.ok(!JSON.stringify(headers).includes(key));
    assert.deepEqual(timings.map(({ phase }) => phase), ["headers", "body"]);
    assert.equal(timings[0].spanId, timings[1].spanId);
    assert.ok(timings[1].durationMs >= timings[0].durationMs);
  });
});

test("signed read callers cover member imports and the other mapped resources", async () => {
  const key = "test-only-signing-key".repeat(2);
  const organizationId = "00000000-0000-4000-8000-000000000001";
  const cases = [
    ["/member-imports/drafts", "web.memberimports"],
    ["/announcements/count", "web.announcements"],
    ["/profile-photos/me", "web.profilephotos"],
    ["/session/activity", "web.session"],
    ["/v1/me/context", "web.context"],
    ["/subscription", "web.subscription"],
    ["/owner/onboarding/first-site", "web.owneronboarding"],
    ["/v1/staff-invitations/resolve", "web.invitations"],
  ];
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_TRACE_SIGNING_KEY: key }, async () => {
    for (const [path, caller] of cases) {
      let headers;
      const result = await tryRequestGymtrackApi(path, {
        organizationId: path.startsWith("/announcements") || path.startsWith("/member-imports") ? organizationId : undefined,
        resolveAuth: authenticated,
        fetcher: async (_, init) => {
          headers = init.headers;
          return Response.json({});
        },
      });
      assert.equal(result.ok, true);
      assert.equal(headers["x-gymtrack-caller"], caller, path);
      const [time, signature] = headers["x-gymtrack-trace-signature"].split(".");
      assert.equal(
        signature,
        createHmac("sha256", key).update(`${time}.${caller}.${headers.traceparent}`).digest("hex"),
        path,
      );
    }
  });
});

test("signed action callers distinguish registration, renewal, collection and staff creation", async () => {
  const key = "test-only-signing-key".repeat(2);
  const organizationId = "00000000-0000-4000-8000-000000000001";
  const memberId = "00000000-0000-4000-8000-000000000002";
  const staffId = "00000000-0000-4000-8000-000000000003";
  const cases = [
    ["POST", "/members/register-and-collect", "web.members.register"],
    ["POST", `/membership-deadlines/${memberId}/renewal`, "web.deadlines.renew"],
    ["POST", "/payments", "web.payments.collect"],
    ["POST", "/payments/fees", "web.payments.fees"],
    ["POST", "/payments/insurance", "web.payments.insurance"],
    ["POST", "/staff", "web.staff.create"],
    ["POST", "/members", "web.members.create"],
    ["PATCH", `/members/${memberId}`, "web.members.update"],
    ["POST", `/members/${memberId}/archive`, "web.members.archive"],
    ["POST", `/payments/${memberId}/reversals`, "web.payments.reverse"],
    ["POST", `/payments/${memberId}/returns`, "web.payments.return"],
    ["POST", `/payments/${memberId}/replacements`, "web.payments.replace"],
    ["POST", `/staff/${staffId}/deactivate`, "web.staff.deactivate"],
    ["POST", "/closures/preview?page=1", "web.closures.preview"],
    ["POST", "/fees", "web.fees.create"],
    ["PATCH", `/fees/${memberId}`, "web.fees.update"],
    ["POST", "/offers", "web.offers.create"],
    ["PUT", `/offers/${memberId}`, "web.offers.update"],
    ["PUT", `/offers/${memberId}/state`, "web.offers.state"],
    ["DELETE", `/offers/${memberId}`, "web.offers.delete"],
    ["POST", `/member-imports/inspect?siteId=${memberId}`, "web.memberimports.inspect"],
    ["POST", `/member-imports/drafts/${memberId}/undo`, "web.memberimports.undo"],
    ["POST", "/memberships/coverage-batch/preview", "web.memberships.coveragebatchpreview"],
    ["POST", "/memberships/coverage-batch", "web.memberships.coveragebatch"],
    ["POST", "/v1/me/password-change", "web.credentials.change"],
    ["POST", "/session/activity", "web.session.activity"],
    ["DELETE", "/profile-photos/me", "web.profilephotos.delete"],
    ["POST", "/v1/admin/organizations/example/approve", "web.admin.write"],
  ];
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_TRACE_SIGNING_KEY: key }, async () => {
    for (const [method, path, caller] of cases) {
      let headers;
      const result = await tryRequestGymtrackApi(path, {
        method,
        organizationId,
        body: method === "DELETE" ? undefined : {},
        resolveAuth: authenticated,
        fetcher: async (_, init) => {
          headers = init.headers;
          return Response.json({});
        },
      });
      assert.equal(result.ok, true, `${method} ${path}`);
      assert.equal(headers["x-gymtrack-caller"], caller, `${method} ${path}`);
      const [time, signature] = headers["x-gymtrack-trace-signature"].split(".");
      assert.equal(
        signature,
        createHmac("sha256", key).update(`${time}.${caller}.${headers.traceparent}`).digest("hex"),
        `${method} ${path}`,
      );
    }
    let fallbackHeaders;
    const fallback = await tryRequestGymtrackApi("/members/unmapped-action", {
      method: "POST",
      organizationId,
      body: {},
      resolveAuth: authenticated,
      fetcher: async (_, init) => {
        fallbackHeaders = init.headers;
        return Response.json({});
      },
    });
    assert.equal(fallback.ok, true);
    assert.equal(fallbackHeaders["x-gymtrack-caller"], "web.action");
  });
});

test("trailing slashes in the configured base URL never leak into the request path", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test" + "/".repeat(100000) },
    async () => {
      let seen;
      await tryRequestGymtrackApi("/v1/staff-invitations/resolve", {
        resolveAuth: authenticated,
        fetcher: async (url) => {
          seen = url;
          return Response.json({});
        },
      });
      assert.equal(seen, "https://api.example.test/v1/staff-invitations/resolve");
    },
  );
});

test("the invitation token travels in the body and never in the URL", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let seen;
    await tryRequestGymtrackApi("/v1/staff-invitations/accept", {
      method: "POST",
      body: { token: TOKEN },
      resolveAuth: authenticated,
      fetcher: async (url, init) => {
        seen = { url, init };
        return Response.json({ organizationId: "org-1", membershipId: "m-1", role: "owner" });
      },
    });
    assert.equal(seen.url.includes(TOKEN), false, "token must not appear in the request URL");
    assert.equal(seen.url.includes("?"), false, "no query string may be constructed");
    assert.deepEqual(JSON.parse(seen.init.body), { token: TOKEN });
    assert.equal(seen.init.headers["content-type"], "application/json");
  });
});

test("missing API configuration is a typed unconfigured outcome, distinct from unauthenticated", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    let called = false;
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        called = true;
        return new Response("");
      },
    });
    assert.equal(result.ok, false);
    assert.equal(called, false);
    assert.equal(result.error.kind, "unconfigured");
    assert.equal(result.error.code, API_URL_UNCONFIGURED_CODE);
    assert.equal(result.error.status, 503);
    assert.notEqual(result.error.kind, "unauthenticated");
  });
});

test("no verified session is a typed unauthenticated outcome and skips the request", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    const fetcher = async () => {
      called = true;
      return new Response("");
    };
    for (const resolveAuth of [
      async () => ({ user: null, accessToken: null }),
      async () => ({ user: { id: "u", email: null }, accessToken: null }),
    ]) {
      const result = await tryRequestGymtrackApi("/v1/me/context", { resolveAuth, fetcher });
      assert.equal(result.ok, false);
      assert.equal(result.error.kind, "unauthenticated");
      assert.equal(result.error.code, NO_SESSION_CODE);
      assert.equal(result.error.status, 401);
    }
    assert.equal(called, false);
  });
});

test("customer resource transport requires a valid organization even with query parameters", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    for (const init of [{}, { organizationId: "bad-id" }]) {
      const result = await tryRequestGymtrackApi("/members?limit=25", {
        resolveAuth: authenticated,
        fetcher: async () => {
          called = true;
          return Response.json({ items: [] });
        },
        ...init,
      });
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.kind, "validation");
    }
    assert.equal(called, false);
  });
});

test("an upstream 401 stays unauthenticated and preserves the status", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => new Response("", { status: 401 }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.kind, "unauthenticated");
    assert.equal(result.error.status, 401);
  });
});

test("sanitized application error codes are preserved; unsafe codes and messages are dropped", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const cases = [
      [400, "INVITATION_INVALID", "INVITATION_INVALID"],
      [403, "ACCOUNT_UNCONFIRMED", "ACCOUNT_UNCONFIRMED"],
      [400, "Some Exception Message", undefined],
      [400, "lowercase_code", undefined],
      [400, "", undefined],
      [500, undefined, undefined],
    ];
    for (const [status, code, expected] of cases) {
      const payload = code === undefined ? { message: "boom" } : { code, message: "boom" };
      const result = await tryRequestGymtrackApi("/v1/staff-invitations/resolve", {
        method: "POST",
        body: { token: TOKEN },
        resolveAuth: authenticated,
        fetcher: async () => new Response(JSON.stringify(payload), { status }),
      });
      assert.equal(result.ok, false);
      assert.equal(result.error.status, status);
      assert.equal(result.error.code, expected, `status ${status} code ${code}`);
      assert.equal(
        result.error.message.includes("boom"),
        false,
        "backend message text must never be surfaced",
      );
    }
  });
});

test("a non-JSON error body (edge protection HTML) yields no code but keeps the status", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => new Response("<html>Vercel Security Checkpoint</html>", { status: 403 }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.status, 403);
    assert.equal(result.error.code, undefined);
    assert.equal(result.error.kind, "unavailable");
  });
});

test("network failure is normalized to unavailable with no HTTP status", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        const error = new Error("fetch failed");
        error.cause = { url: "https://api.example.test/v1/me/context", headers: { Authorization: "Bearer x" } };
        throw error;
      },
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.kind, "unavailable");
    assert.equal(result.error.status, 0);
    assert.equal(result.error.code, NETWORK_FAILURE_CODE);
    assert.equal(JSON.stringify(result).includes(ACCESS_TOKEN), false);
  });
});

test("a malformed 200 body is an unavailable transport error, not a successful empty result", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => new Response("{not json", { status: 200 }),
    });
    assert.equal(result.ok, false);
    assert.equal(result.error.kind, "unavailable");
    assert.equal(result.error.code, MALFORMED_RESPONSE_CODE);
    assert.equal(result.error.status, 502);
  });
});

test("only a DELETE or a PUT may be answered without a body", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const answered = (method) => tryRequestGymtrackApi("/message-texts/welcome/fr", {
      method,
      organizationId: "00000000-0000-4000-8000-000000000001",
      resolveAuth: authenticated,
      fetcher: async () => new Response(null, { status: 204 }),
    });
    for (const method of ["DELETE", "PUT"]) {
      const empty = await answered(method);
      assert.equal(empty.ok, true, method);
      assert.equal(empty.data, null, method);
    }
    for (const method of ["GET", "POST", "PATCH"]) {
      const refused = await answered(method);
      assert.equal(refused.ok, false, method);
      assert.equal(refused.error.code, MALFORMED_RESPONSE_CODE, method);
    }
  });
});

test("a JSON null body parses but is handed to the caller's normalizer as null", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => new Response("null", { status: 200 }),
    });
    assert.equal(result.ok, true);
    assert.equal(result.data, null);
  });
});

test("no secret, token, Authorization value or request body appears in any error", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      const failures = [
        { fetcher: async () => { throw new Error(`network down for ${TOKEN}`); } },
        { fetcher: async () => new Response("server exploded", { status: 500 }) },
        { fetcher: async () => new Response("nope", { status: 400 }) },
        { fetcher: async () => new Response("{{{", { status: 200 }) },
      ];
      for (const { fetcher } of failures) {
        const result = await tryRequestGymtrackApi("/v1/staff-invitations/accept", {
          method: "POST",
          body: { token: TOKEN },
          resolveAuth: authenticated,
          fetcher,
        });
        assert.equal(result.ok, false);
        const serialized = JSON.stringify({
          name: result.error.name,
          message: result.error.message,
          status: result.error.status,
          code: result.error.code,
          kind: result.error.kind,
          keys: Object.keys(result.error),
        });
        for (const sentinel of [TOKEN, BYPASS_SECRET, ACCESS_TOKEN, "Bearer", "token"]) {
          assert.equal(
            serialized.includes(sentinel),
            false,
            `error leaked ${sentinel}: ${serialized}`,
          );
        }
        assert.deepEqual(
          Object.keys(result.error).sort(),
          ["code", "kind", "name", "status"],
        );
      }
    },
  );
});

test("the transport logs nothing at all on success or failure", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      const { captured } = await captureOutput(async () => {
        await tryRequestGymtrackApi("/v1/staff-invitations/accept", {
          method: "POST",
          body: { token: TOKEN },
          resolveAuth: authenticated,
          fetcher: async () => Response.json({ organizationId: "org-1", membershipId: "m-1", role: "owner" }),
        });
        await tryRequestGymtrackApi("/v1/staff-invitations/accept", {
          method: "POST",
          body: { token: TOKEN },
          resolveAuth: authenticated,
          fetcher: async () => { throw new Error("network down"); },
        });
        await tryRequestGymtrackApi("/v1/staff-invitations/accept", {
          method: "POST",
          body: { token: TOKEN },
          resolveAuth: authenticated,
          fetcher: async () => new Response(JSON.stringify({ code: "INVITATION_INVALID" }), { status: 400 }),
        });
      });
      assert.deepEqual(captured, [], `transport produced output: ${JSON.stringify(captured)}`);
    },
  );
});

test("sanitizeApiErrorCode keeps only short uppercase identifiers", () => {
  assert.equal(sanitizeApiErrorCode("INVITATION_INVALID"), "INVITATION_INVALID");
  assert.equal(sanitizeApiErrorCode("A"), "A");
  assert.equal(sanitizeApiErrorCode("X".repeat(64)), "X".repeat(64));
  for (const bad of ["X".repeat(65), "1BAD", "_BAD", "bad", "ACCOUNT UNCONFIRMED", "", null, undefined, 1, {}, []]) {
    assert.equal(sanitizeApiErrorCode(bad), undefined, String(bad));
  }
});

test("GymtrackApiError is a real Error subclass with a stable identity", () => {
  const error = new GymtrackApiError("unavailable", "safe message", { status: 500, code: "X" });
  assert.ok(error instanceof Error);
  assert.ok(error instanceof GymtrackApiError);
  assert.equal(error.name, "GymtrackApiError");
  assert.equal(error.status, 500);
  assert.equal(error.code, "X");
  assert.equal(error.message, "safe message");
});

const PUBLIC_KEY = "00000000-0000-4000-8000-000000000001";
const PUBLIC_BODY = {
  fullName: "Salma El Amrani",
  email: "salma@example.ma",
  phone: "+212612345678",
  gymName: "Atlas Gym",
};

test("the anonymous transport sends no identity and only calls /demo-requests", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", GYMTRACK_API_PROTECTION_BYPASS_SECRET: BYPASS_SECRET },
    async () => {
      let seen;
      const result = await requestGymtrackPublicApi(PUBLIC_DEMO_REQUEST_PATH, {
        body: PUBLIC_BODY,
        idempotencyKey: PUBLIC_KEY,
        clientAddress: "203.0.113.7",
        relaySecret: "relay-secret",
        fetcher: async (url, init) => {
          seen = { url, init };
          return Response.json({ status: "pending" }, { status: 201 });
        },
      });
      assert.deepEqual(result, { status: 201, data: { status: "pending" } });
      assert.equal(seen.url, "https://api.example.test/demo-requests");
      assert.equal(seen.init.method, "POST");
      assert.equal(seen.init.cache, "no-store");
      assert.equal(seen.init.headers.Authorization, undefined);
      assert.equal(seen.init.headers["Idempotency-Key"], PUBLIC_KEY);
      assert.equal(seen.init.headers["x-gymtrack-demo-client-address"], "203.0.113.7");
      assert.equal(seen.init.headers["x-gymtrack-demo-relay-secret"], "relay-secret");
      assert.equal(seen.init.headers[VERCEL_PROTECTION_BYPASS_HEADER], BYPASS_SECRET);
      assert.deepEqual(JSON.parse(seen.init.body), PUBLIC_BODY);
    },
  );
});

test("the anonymous transport refuses any other path", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    await assert.rejects(
      () =>
        requestGymtrackPublicApi("/members", {
          body: PUBLIC_BODY,
          idempotencyKey: PUBLIC_KEY,
          fetcher: async () => {
            called = true;
            return Response.json({});
          },
        }),
      (error) => error instanceof GymtrackApiError && error.status === 400,
    );
    assert.equal(called, false);
  });
});

test("the anonymous transport keeps failures secret-free and never reports success", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    await assert.rejects(
      () =>
        requestGymtrackPublicApi(PUBLIC_DEMO_REQUEST_PATH, {
          body: PUBLIC_BODY,
          idempotencyKey: PUBLIC_KEY,
          fetcher: async () => {
            throw new Error(`connect failed to https://user:${ACCESS_TOKEN}@db.example`);
          },
        }),
      (error) =>
        error instanceof GymtrackApiError &&
        error.code === NETWORK_FAILURE_CODE &&
        !error.message.includes(ACCESS_TOKEN) &&
        !error.message.includes("db.example"),
    );

    await assert.rejects(
      () =>
        requestGymtrackPublicApi(PUBLIC_DEMO_REQUEST_PATH, {
          body: PUBLIC_BODY,
          idempotencyKey: PUBLIC_KEY,
          fetcher: async () => new Response("not json", { status: 200 }),
        }),
      (error) => error instanceof GymtrackApiError && error.code === MALFORMED_RESPONSE_CODE,
    );
  });
});

test("the anonymous transport reports an unconfigured API URL", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    await assert.rejects(
      () =>
        requestGymtrackPublicApi(PUBLIC_DEMO_REQUEST_PATH, {
          body: PUBLIC_BODY,
          idempotencyKey: PUBLIC_KEY,
          fetcher: async () => Response.json({ status: "pending" }),
        }),
      (error) => error instanceof GymtrackApiError && error.code === API_URL_UNCONFIGURED_CODE,
    );
  });
});

test("invitation account eligibility uses only the anonymous allowlisted body transport", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let seen;
    const result = await requestGymtrackPublicApi("/staff-invitations/account-eligibility", {
      body: { token: TOKEN, email: "owner@example.test" },
      fetcher: async (url, init) => {
        seen = { url, init };
        return Response.json({ eligible: true });
      },
    });
    assert.equal(result.status, 200);
    assert.equal(seen.url, "https://api.example.test/staff-invitations/account-eligibility");
    assert.equal(seen.init.method, "POST");
    assert.equal(seen.init.cache, "no-store");
    assert.equal(seen.init.headers.Authorization, undefined);
    assert.deepEqual(JSON.parse(seen.init.body), { token: TOKEN, email: "owner@example.test" });
  });
});

test("deadline export forwards the unread body and propagates client abort", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const client = new AbortController();
    const body = new ReadableStream();
    let upstreamSignal;
    const result = await tryRequestGymtrackDeadlineCsv("/membership-deadlines/export", {
      organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      resolveAuth: authenticated,
      fetcher: async (_url, init) => {
        upstreamSignal = init.signal;
        assert.equal(init.redirect, "error");
        assert.equal(new Headers(init.headers).get("authorization"), `Bearer ${ACCESS_TOKEN}`);
        return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8" } });
      },
    }, client.signal);
    assert.equal(result.ok, true);
    assert.equal(result.data, body);
    assert.equal(body.locked, false);
    client.abort();
    assert.equal(upstreamSignal.aborted, true);
  });
});

test("deadline export preserves the typed size rejection", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackDeadlineCsv("/membership-deadlines/export", {
      organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      resolveAuth: authenticated,
      fetcher: async () => Response.json({ code: "DEADLINE_EXPORT_TOO_LARGE" }, { status: 413 }),
    }, new AbortController().signal);
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.status, 413);
      assert.equal(result.error.code, "DEADLINE_EXPORT_TOO_LARGE");
    }
  });
});

test("member import confirm and continue allow two minutes to process a group", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const timeouts = [];
    const originalTimeout = AbortSignal.timeout;
    AbortSignal.timeout = (ms) => {
      timeouts.push(ms);
      return new AbortController().signal;
    };
    const seen = [];
    const draftId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const organizationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const fetcher = async (url, init) => {
      seen.push({ url, method: init.method, organization: init.headers["x-organization-id"] });
      return Response.json({ draftId, status: "imported" });
    };
    try {
      for (const [request, action] of [
        [tryRequestGymtrackImportConfirmDraft, "import"],
        [tryRequestGymtrackImportContinueDraft, "continue"],
        [tryRequestGymtrackImportUndoDraft, "undo"],
      ]) {
        const result = await request(draftId, { organizationId, resolveAuth: authenticated, fetcher });
        assert.equal(result.ok, true);
        assert.equal(seen.at(-1).url, `https://api.example.test/member-imports/drafts/${draftId}/${action}`);
        assert.equal(seen.at(-1).method, "POST");
        assert.equal(seen.at(-1).organization, organizationId);
      }
    } finally {
      AbortSignal.timeout = originalTimeout;
    }
    assert.deepEqual(timeouts, [120_000, 120_000, 120_000]);
  });
});

test("member import undo preview and result build bounded paths without side effects", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const draftId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const organizationId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const seen = [];
    const fetcher = async (url, init) => {
      seen.push({ url, method: init.method, organization: init.headers["x-organization-id"] });
      return Response.json({ ok: true });
    };
    const init = { organizationId, resolveAuth: authenticated, fetcher };
    assert.equal((await tryRequestGymtrackImportResult(draftId, init)).ok, true);
    assert.equal((await tryRequestGymtrackImportUndoPreview(draftId, init)).ok, true);
    assert.equal((await tryRequestGymtrackImportUndoPreview(draftId, init, "removable", 100)).ok, true);
    assert.equal((await tryRequestGymtrackImportUndoPreview(draftId, init, undefined, 0)).ok, true);
    assert.deepEqual(seen.map(({ url }) => url), [
      `https://api.example.test/member-imports/drafts/${draftId}/result`,
      `https://api.example.test/member-imports/drafts/${draftId}/undo-preview`,
      `https://api.example.test/member-imports/drafts/${draftId}/undo-preview?group=removable&after=100`,
      `https://api.example.test/member-imports/drafts/${draftId}/undo-preview?after=0`,
    ]);
    assert.deepEqual(seen.map(({ method }) => method), ["GET", "GET", "GET", "GET"]);
    assert.ok(seen.every(({ organization }) => organization === organizationId));
    const bad = await tryRequestGymtrackImportUndoPreview("not-a-draft", init);
    assert.equal(bad.ok, false);
    if (!bad.ok) assert.equal(bad.error.kind, "validation");
  });
});

test("member import refused CSV streams the body and propagates client abort", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const originalTimeout = AbortSignal.timeout;
    const timeoutCalls = [];
    AbortSignal.timeout = (ms) => {
      timeoutCalls.push(ms);
      return new AbortController().signal;
    };
    const client = new AbortController();
    const body = new ReadableStream();
    let upstreamSignal;
    try {
      const result = await tryRequestGymtrackImportRefusedCsv(
        "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        {
          organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
          resolveAuth: authenticated,
          fetcher: async (url, init) => {
            assert.match(url, /\/member-imports\/drafts\/bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb\/refused\.csv$/);
            upstreamSignal = init.signal;
            assert.equal(init.redirect, "error");
            return new Response(body, { headers: { "content-type": "text/csv; charset=utf-8" } });
          },
        },
        client.signal,
      );
      assert.equal(result.ok, true);
      assert.equal(result.data, body);
      assert.equal(body.locked, false);
      assert.deepEqual(timeoutCalls, [120_000]);
      client.abort();
      assert.equal(upstreamSignal.aborted, true);
    } finally {
      AbortSignal.timeout = originalTimeout;
    }
  });
});

test("member import refused CSV rejects error, wrong media type and missing bodies", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const draftId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    const init = (fetcher) => ({
      organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      resolveAuth: authenticated,
      fetcher,
    });
    const missing = await tryRequestGymtrackImportRefusedCsv(
      draftId,
      init(async () => Response.json({ code: "NOT_FOUND" }, { status: 404 })),
      new AbortController().signal,
    );
    assert.equal(missing.ok, false);
    if (!missing.ok) {
      assert.equal(missing.error.status, 404);
      assert.equal(missing.error.code, "NOT_FOUND");
    }
    const wrongType = await tryRequestGymtrackImportRefusedCsv(
      draftId,
      init(async () => new Response("<html>", { headers: { "content-type": "text/html" } })),
      new AbortController().signal,
    );
    assert.equal(wrongType.ok, false);
    if (!wrongType.ok) assert.equal(wrongType.error.code, MALFORMED_RESPONSE_CODE);
    const noBody = await tryRequestGymtrackImportRefusedCsv(
      draftId,
      init(async () => new Response(null, { status: 200, headers: { "content-type": "text/csv" } })),
      new AbortController().signal,
    );
    assert.equal(noBody.ok, false);
    if (!noBody.ok) assert.equal(noBody.error.code, MALFORMED_RESPONSE_CODE);
  });
});

test("a pre-aborted caller signal is reported as cancelled without dispatch", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    controller.abort();
    let called = false;
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        called = true;
        return Response.json({ ok: true });
      },
      signal: controller.signal,
    });
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
  });
});

test("an in-flight abort is classified as cancellation, not a network failure", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const resultPromise = tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        controller.abort();
        throw new DOMException("aborted", "AbortError");
      },
      signal: controller.signal,
    });
    const result = await resultPromise;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
  });
});

test("timeout classification is unchanged when the caller signal is not aborted", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        throw new DOMException("timeout", "TimeoutError");
      },
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, NETWORK_FAILURE_CODE);
  });
});

test("a 5xx response keeps its status and code", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => Response.json({ code: "BOOM" }, { status: 500 }),
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.status, 500);
      assert.equal(result.error.code, "BOOM");
    }
  });
});

test("auth-time abort is reported as cancelled without dispatch", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    let called = false;
    const resultPromise = tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: async () => {
        await new Promise((resolve) => controller.signal.addEventListener("abort", resolve, { once: true }));
        return { user: { id: "user-1", email: "owner@example.com" }, accessToken: ACCESS_TOKEN };
      },
      fetcher: async () => {
        called = true;
        return Response.json({ ok: true });
      },
      signal: controller.signal,
    });
    controller.abort();
    const result = await resultPromise;
    assert.equal(called, false);
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
  });
});

test("a held non-OK error body that rejects on abort is classified as cancellation", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const resultPromise = tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        controller.abort();
        const stream = new ReadableStream({
          start(controllerStream) {
            const onAbort = () => {
              try {
                controllerStream.error(new DOMException("aborted", "AbortError"));
              } catch {
              }
            };
            if (controller.signal.aborted) onAbort();
            else controller.signal.addEventListener("abort", onAbort, { once: true });
          },
        });
        return new Response(stream, {
          status: 500,
          headers: { "content-type": "application/json" },
        });
      },
      signal: controller.signal,
    });
    const result = await resultPromise;
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
  });
});

test("a valid decoded non-OK response is preserved even if the caller aborts late", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        const response = Response.json({ code: "BOOM" }, { status: 500 });
        queueMicrotask(() => controller.abort());
        return response;
      },
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    if (!result.ok) {
      assert.equal(result.error.status, 500);
      assert.equal(result.error.code, "BOOM");
    }
  });
});

test("a response body parse aborted during dispatch is classified as cancellation", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        controller.abort();
        return new Response("not json", { status: 200, headers: { "content-type": "application/json" } });
      },
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
  });
});

test("timeout winning before a later caller abort is not classified as cancellation", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const controller = new AbortController();
    const result = await tryRequestGymtrackApi("/v1/me/context", {
      resolveAuth: authenticated,
      fetcher: async () => {
        setTimeout(() => controller.abort(), 0);
        throw new DOMException("timeout", "TimeoutError");
      },
      signal: controller.signal,
    });
    assert.equal(result.ok, false);
    if (!result.ok) assert.equal(result.error.code, NETWORK_FAILURE_CODE);
  });
});

test("caller abort that wins before a later timeout is still cancellation on body parse", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const originalTimeout = AbortSignal.timeout;
    const timeoutController = new AbortController();
    AbortSignal.timeout = () => timeoutController.signal;
    const callerController = new AbortController();
    try {
      const resultPromise = tryRequestGymtrackApi("/v1/me/context", {
        resolveAuth: authenticated,
        fetcher: async () => {
          callerController.abort();
          return {
            ok: true,
            status: 200,
            headers: new Headers({ "content-type": "application/json" }),
            body: null,
            json: async () => {
              timeoutController.abort();
              throw new SyntaxError("bad json");
            },
          };
        },
        signal: callerController.signal,
      });
      const result = await resultPromise;
      assert.equal(result.ok, false);
      if (!result.ok) assert.equal(result.error.code, REQUEST_CANCELLED_CODE);
    } finally {
      AbortSignal.timeout = originalTimeout;
    }
  });
});

const PHOTO_ORGANIZATION = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const PHOTO_ID = "11111111-1111-4111-8111-111111111111";

test("organization logo requests are dispatched for GET, PUT and DELETE with the organization header", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const seen = [];
    const fetcher = async (url, init) => {
      seen.push({ url, init });
      if (init.method === "PUT") return Response.json({ photoVersion: PHOTO_ID });
      if (init.method === "DELETE") return new Response(null, { status: 204 });
      return new Response(new Uint8Array([1, 2, 3]), { headers: { "content-type": "image/webp", etag: `"${PHOTO_ID}"` } });
    };
    const read = await tryRequestGymtrackPhoto("/profile-photos/organization", {
      organizationId: PHOTO_ORGANIZATION,
      resolveAuth: authenticated,
      fetcher,
    });
    assert.equal(read.ok, true);
    const saved = await tryRequestGymtrackPhoto("/profile-photos/organization", {
      method: "PUT",
      organizationId: PHOTO_ORGANIZATION,
      binaryBody: new Uint8Array([4, 5, 6]),
      binaryContentType: "image/png",
      resolveAuth: authenticated,
      fetcher,
    });
    assert.equal(saved.ok, true);
    const removed = await tryRequestGymtrackPhoto("/profile-photos/organization", {
      method: "DELETE",
      organizationId: PHOTO_ORGANIZATION,
      resolveAuth: authenticated,
      fetcher,
    });
    assert.equal(removed.ok, true);
    assert.deepEqual(seen.map(({ url }) => url), [
      "https://api.example.test/profile-photos/organization",
      "https://api.example.test/profile-photos/organization",
      "https://api.example.test/profile-photos/organization",
    ]);
    assert.deepEqual(seen.map(({ init }) => init.method), ["GET", "PUT", "DELETE"]);
    for (const { init } of seen) {
      const headers = new Headers(init.headers);
      assert.equal(headers.get("x-organization-id"), PHOTO_ORGANIZATION);
      assert.equal(headers.get("authorization"), `Bearer ${ACCESS_TOKEN}`);
    }
    assert.deepEqual([...seen[1].init.body], [4, 5, 6]);
    assert.equal(new Headers(seen[1].init.headers).get("content-type"), "image/png");
  });
});

test("organization logo requests without a valid organization id never dispatch", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    const fetcher = async () => {
      called = true;
      return new Response(new Uint8Array([1]), { headers: { "content-type": "image/webp" } });
    };
    for (const [init, code] of [
      [{}, "ORGANIZATION_SELECTION_REQUIRED"],
      [{ organizationId: "bad-id" }, "INVALID_ORGANIZATION_ID"],
    ]) {
      const result = await tryRequestGymtrackPhoto("/profile-photos/organization", {
        resolveAuth: authenticated,
        fetcher,
        ...init,
      });
      assert.equal(result.ok, false);
      if (!result.ok) {
        assert.equal(result.error.kind, "validation");
        assert.equal(result.error.status, 400);
        assert.equal(result.error.code, code);
      }
    }
    assert.equal(called, false);
  });
});

test("only the exact organization logo path is accepted and lookalikes never dispatch", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    let called = false;
    const fetcher = async () => {
      called = true;
      return new Response(new Uint8Array([1]));
    };
    for (const path of [
      `/profile-photos/organization/`,
      `/profile-photos/organization/extra`,
      `/profile-photos/organization/${PHOTO_ORGANIZATION}`,
      `/profile-photos/organization?organization=${PHOTO_ORGANIZATION}`,
      `/profile-photos/organizations`,
      `/profile-photos/organization-logo`,
      `/profile-photos/other`,
      `/profile-photos/me/extra`,
    ]) {
      const result = await tryRequestGymtrackPhoto(path, {
        organizationId: PHOTO_ORGANIZATION,
        resolveAuth: authenticated,
        fetcher,
      });
      assert.equal(result.ok, false, path);
      if (!result.ok) {
        assert.equal(result.error.status, 400, path);
        assert.equal(result.error.code, "INVALID_PHOTO", path);
      }
    }
    assert.equal(called, false);
  });
});

test("member, staff and personal photo paths still dispatch", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const seen = [];
    const fetcher = async (url, init) => {
      seen.push({ url, init });
      return new Response(new Uint8Array([1]), { headers: { "content-type": "image/webp" } });
    };
    for (const [path, organizationId] of [
      [`/profile-photos/members/${PHOTO_ID}`, PHOTO_ORGANIZATION],
      [`/profile-photos/staff/${PHOTO_ID}`, PHOTO_ORGANIZATION],
      [`/profile-photos/me`, undefined],
    ]) {
      const result = await tryRequestGymtrackPhoto(path, {
        ...(organizationId ? { organizationId } : {}),
        resolveAuth: authenticated,
        fetcher,
      });
      assert.equal(result.ok, true, path);
    }
    assert.deepEqual(seen.map(({ url }) => url), [
      `https://api.example.test/profile-photos/members/${PHOTO_ID}`,
      `https://api.example.test/profile-photos/staff/${PHOTO_ID}`,
      `https://api.example.test/profile-photos/me`,
    ]);
    assert.equal(new Headers(seen[2].init.headers).has("x-organization-id"), false);
  });
});

test("gym export posts the password for one organization and accepts only a ZIP", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const init = (fetcher) => ({ organizationId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", resolveAuth: authenticated, fetcher });
    const signal = new AbortController().signal;
    const body = new ReadableStream();
    const accepted = await tryRequestGymtrackGymExport("secret", init(async (url, request) => {
      assert.equal(String(url), "https://api.example.test/gym-export");
      assert.equal(request.method, "POST");
      assert.equal(request.redirect, "error");
      assert.equal(request.body, JSON.stringify({ password: "secret" }));
      assert.equal(request.headers["x-organization-id"], "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa");
      return new Response(body, { headers: { "content-type": "application/zip" } });
    }), signal);
    assert.equal(accepted.ok, true);
    assert.equal(accepted.data, body);

    const refused = await tryRequestGymtrackGymExport("wrong", init(async () => Response.json({ code: "REAUTH_REQUIRED" }, { status: 403 })), signal);
    assert.equal(refused.ok, false);
    assert.equal(refused.error.code, "REAUTH_REQUIRED");
    const page = await tryRequestGymtrackGymExport("secret", init(async () => new Response("<html>", { headers: { "content-type": "text/html" } })), signal);
    assert.equal(page.ok, false);
  });
});

test("the API accepts every caller name the web can sign", () => {
  const names = (path, pattern) => new Set(readFileSync(new URL(path, import.meta.url), "utf8").match(pattern)?.map((name) => name.slice(1, -1)));
  const sent = names("./server-api.ts", /"web\.[a-z.]+"/g);
  const accepted = names("../../../../api/src/telemetry/telemetry.request.ts", /'web\.[a-z.]+'/g);
  assert.ok(sent.size > 50);
  assert.deepEqual([...sent].filter((name) => !accepted.has(name)), []);
});
