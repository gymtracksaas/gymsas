import test from "node:test";
import assert from "node:assert/strict";

import { relayPasswordRecovery } from "./password-recovery.ts";

async function withApiUrl(value, run) {
  const names = ["GYMTRACK_API_URL", "NEXT_PUBLIC_API_URL"];
  const previous = names.map((name) => process.env[name]);
  for (const name of names) delete process.env[name];
  if (value !== undefined) process.env.NEXT_PUBLIC_API_URL = value;
  try {
    return await run();
  } finally {
    names.forEach((name, index) => {
      if (previous[index] === undefined) delete process.env[name];
      else process.env[name] = previous[index];
    });
  }
}

const request = (body) =>
  new Request("https://attacker.example/submit", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

const COMPLETION = { secret: "synthetic-recovery-secret", newPassword: "synthetic-password" };

async function relay(operation, body, answer) {
  const calls = [];
  const response = await withApiUrl("https://api.example.invalid", () =>
    relayPasswordRecovery(request(body), operation, async (url, init) => {
      calls.push({ url: String(url), init });
      return answer();
    }),
  );
  return { calls, status: response.status, cache: response.headers.get("cache-control"), body: await response.json() };
}

test("the relay forwards only the allowed fields without any identity", async () => {
  const result = await relay(
    "request",
    { email: "owner@example.ma", extra: "ignored" },
    () => Response.json({ status: "accepted" }, { status: 202 }),
  );
  assert.equal(result.calls[0].url, "https://api.example.invalid/password-recovery");
  assert.deepEqual(JSON.parse(result.calls[0].init.body), { email: "owner@example.ma" });
  assert.equal(new Headers(result.calls[0].init.headers).has("authorization"), false);
  assert.deepEqual(
    { status: result.status, cache: result.cache, body: result.body },
    { status: 202, cache: "no-store", body: { status: "accepted" } },
  );
});

test("the relay passes on documented codes and nothing else", async () => {
  const refused = await relay("complete", COMPLETION, () =>
    Response.json({ code: "LINK_INVALID", message: "PRIVATE" }, { status: 410 }),
  );
  assert.equal(refused.calls[0].url, "https://api.example.invalid/password-recovery/complete");
  assert.deepEqual(refused.body, { code: "LINK_INVALID" });
  assert.equal(refused.status, 410);

  for (const answer of [
    () => Response.json({ code: "PRIVATE" }, { status: 500 }),
    () => Response.json({ status: "accepted" }, { status: 200 }),
    () => new Response("<html>", { status: 200 }),
    () => {
      throw new Error("timeout");
    },
  ]) {
    const result = await relay("complete", COMPLETION, answer);
    assert.deepEqual(result.body, { code: "OUTCOME_UNKNOWN" });
    assert.equal(result.status, 503);
  }
});

test("nothing is sent for a malformed body or an unconfigured API", async () => {
  const malformed = await relay("complete", { secret: 1 }, () => Response.json({}));
  assert.equal(malformed.status, 400);
  assert.equal(malformed.calls.length, 0);

  const response = await withApiUrl(undefined, () =>
    relayPasswordRecovery(request(COMPLETION), "complete"),
  );
  assert.deepEqual(await response.json(), { code: "SERVICE_UNAVAILABLE" });
});
