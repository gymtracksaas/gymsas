import test from "node:test";
import assert from "node:assert/strict";

import {
  demoRequestRelaySecret,
  mapDemoRequestResponse,
  submitDemoRequest,
} from "./demo-request.ts";

async function withApiEnv(env, fn) {
  const previous = {
    NEXT_PUBLIC_API_URL: process.env.NEXT_PUBLIC_API_URL,
    GYMTRACK_API_PROTECTION_BYPASS_SECRET: process.env.GYMTRACK_API_PROTECTION_BYPASS_SECRET,
    DEMO_REQUEST_RELAY_SECRET: process.env.DEMO_REQUEST_RELAY_SECRET,
  };
  const set = (key, value) => {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  };
  set("NEXT_PUBLIC_API_URL", env.NEXT_PUBLIC_API_URL);
  set("GYMTRACK_API_PROTECTION_BYPASS_SECRET", env.GYMTRACK_API_PROTECTION_BYPASS_SECRET);
  set("DEMO_REQUEST_RELAY_SECRET", env.DEMO_REQUEST_RELAY_SECRET);
  try {
    return await fn();
  } finally {
    for (const [key, value] of Object.entries(previous)) set(key, value);
  }
}

const VALUES = {
  fullName: "Salma El Amrani",
  email: "salma@example.ma",
  phone: "+212612345678",
  gymName: "Atlas Gym",
};
const KEY = "00000000-0000-4000-8000-000000000001";

test("mapDemoRequestResponse accepts only the documented success shape", () => {
  assert.deepEqual(mapDemoRequestResponse(201, { status: "pending" }), {
    kind: "success",
    created: true,
  });
  assert.deepEqual(mapDemoRequestResponse(200, { status: "pending" }), {
    kind: "success",
    created: false,
  });
  assert.deepEqual(mapDemoRequestResponse(200, { status: "approved" }), {
    kind: "unavailable",
  });
  assert.deepEqual(mapDemoRequestResponse(201, {}), { kind: "unavailable" });
  assert.deepEqual(mapDemoRequestResponse(201, "ok"), { kind: "unavailable" });
});

test("mapDemoRequestResponse whitelists field errors and flags", () => {
  assert.deepEqual(
    mapDemoRequestResponse(400, {
      code: "VALIDATION_ERROR",
      fields: { email: "INVALID", injected: "REQUIRED", phone: "NOPE" },
    }),
    {
      kind: "invalid",
      fields: { email: "INVALID" },
      unknownField: false,
      tooLarge: false,
    },
  );
  assert.deepEqual(mapDemoRequestResponse(400, { code: "UNKNOWN_FIELD" }), {
    kind: "invalid",
    fields: {},
    unknownField: true,
    tooLarge: false,
  });
  assert.deepEqual(mapDemoRequestResponse(413, { code: "PAYLOAD_TOO_LARGE" }), {
    kind: "invalid",
    fields: {},
    unknownField: false,
    tooLarge: true,
  });
  assert.deepEqual(mapDemoRequestResponse(409, { code: "IDEMPOTENCY_CONFLICT" }), {
    kind: "conflict",
  });
  assert.deepEqual(
    mapDemoRequestResponse(429, { code: "RATE_LIMITED", retryAfterSeconds: 600 }),
    { kind: "rate_limited", retryAfterSeconds: 600 },
  );
  assert.deepEqual(mapDemoRequestResponse(429, { code: "RATE_LIMITED" }), {
    kind: "rate_limited",
    retryAfterSeconds: 60,
  });
  assert.deepEqual(mapDemoRequestResponse(503, { code: "SERVICE_UNAVAILABLE" }), {
    kind: "unavailable",
  });
  assert.deepEqual(mapDemoRequestResponse(500, null), { kind: "unavailable" });
});

test("submitDemoRequest posts without an Authorization header and forwards the retry key", async () => {
  await withApiEnv(
    { NEXT_PUBLIC_API_URL: "https://api.example.test", DEMO_REQUEST_RELAY_SECRET: "relay-secret" },
    async () => {
      let seen;
      const result = await submitDemoRequest({
        body: VALUES,
        idempotencyKey: KEY,
        clientAddress: "203.0.113.7",
        relaySecret: "relay-secret",
        fetcher: async (url, init) => {
          seen = { url, init };
          return Response.json({ status: "pending" }, { status: 201 });
        },
      });
      assert.deepEqual(result, { kind: "success", created: true });
      assert.equal(seen.url, "https://api.example.test/demo-requests");
      assert.equal(seen.init.method, "POST");
      assert.equal(seen.init.cache, "no-store");
      assert.equal(seen.init.headers.Authorization, undefined);
      assert.equal(seen.init.headers["Idempotency-Key"], KEY);
      assert.equal(seen.init.headers["x-gymtrack-demo-client-address"], "203.0.113.7");
      assert.equal(seen.init.headers["x-gymtrack-demo-relay-secret"], "relay-secret");
      assert.equal(JSON.parse(seen.init.body).email, VALUES.email);
    },
  );
});

test("submitDemoRequest reports a network failure as unavailable, never success", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: "https://api.example.test" }, async () => {
    const result = await submitDemoRequest({
      body: VALUES,
      idempotencyKey: KEY,
      fetcher: async () => {
        throw new Error("socket hang up");
      },
    });
    assert.deepEqual(result, { kind: "unavailable" });
  });
});

test("submitDemoRequest reports an unconfigured API as unavailable", async () => {
  await withApiEnv({ NEXT_PUBLIC_API_URL: undefined }, async () => {
    const result = await submitDemoRequest({
      body: VALUES,
      idempotencyKey: KEY,
      fetcher: async () => Response.json({ status: "pending" }),
    });
    assert.deepEqual(result, { kind: "unavailable" });
  });
});

test("the relay secret is read only from a server-only variable", () => {
  assert.equal(demoRequestRelaySecret({ DEMO_REQUEST_RELAY_SECRET: " s " }), "s");
  assert.equal(demoRequestRelaySecret({ DEMO_REQUEST_RELAY_SECRET: "   " }), undefined);
  assert.equal(demoRequestRelaySecret({}), undefined);
});
