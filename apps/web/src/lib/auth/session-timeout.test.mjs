import { sessionReturnPath } from "./session-return.ts";
import test, { after } from "node:test";
import assert from "node:assert/strict";

const key = "session-timeout-test-key-with-at-least-32-bytes";
const previousKey = process.env.GYMTRACK_SESSION_SIGNING_KEY;
process.env.GYMTRACK_SESSION_SIGNING_KEY = key;
const { ABSOLUTE_TIMEOUT_MS, SESSION_COOKIE_RETENTION_SECONDS, decodeSessionTimeout, encodeSessionTimeout, sessionTimeoutExpired, sessionTimeoutRemaining } = await import("./session-timeout.ts");

test("signed timeout state round-trips and rejects changed payloads", () => {
  const state = { sessionId: "session-1", startedAt: 1_000, lastActivityAt: 2_000 };
  const encoded = encodeSessionTimeout(state);
  assert.deepEqual(decodeSessionTimeout(encoded), state);
  const [payload, signature] = encoded.split(".");
  assert.equal(decodeSessionTimeout(`${payload.slice(0, -1)}A.${signature}`), null);
  assert.equal(decodeSessionTimeout(`${payload}.${signature.slice(0, -1)}A`), null);
  assert.equal(decodeSessionTimeout("not-a-signed-cookie"), null);
});

test("idle and absolute deadlines expire at their boundaries and bind to one Supabase session", () => {
  assert.ok(SESSION_COOKIE_RETENTION_SECONDS * 1000 > ABSOLUTE_TIMEOUT_MS);
  const now = 10_000_000;
  const state = { sessionId: "session-1", startedAt: now - 100, lastActivityAt: now - 3_599_999 };
  assert.equal(sessionTimeoutExpired(state, "session-1", now), false);
  assert.equal(sessionTimeoutExpired(state, "other-session", now), true);
  assert.equal(sessionTimeoutExpired({ ...state, lastActivityAt: now - 3_600_000 }, "session-1", now), true);
  assert.equal(sessionTimeoutExpired({ ...state, startedAt: now - 8 * 60 * 60 * 1000 }, "session-1", now), true);
  assert.deepEqual(sessionTimeoutRemaining(state, now), { idleMs: 1, absoluteMs: 28_799_900 });
});

test("missing or malformed signing keys fail closed when signing", () => {
  process.env.GYMTRACK_SESSION_SIGNING_KEY = "short";
  assert.throws(() => encodeSessionTimeout({ sessionId: "session-1", startedAt: 1, lastActivityAt: 1 }));
  process.env.GYMTRACK_SESSION_SIGNING_KEY = key;
});

after(() => {
  if (previousKey === undefined) delete process.env.GYMTRACK_SESSION_SIGNING_KEY;
  else process.env.GYMTRACK_SESSION_SIGNING_KEY = previousKey;
});

test("resume accepts workspace pages and discards credentials, fragments and redirect parameters", () => {
  assert.equal(sessionReturnPath("/admin/organizations/abc?token=secret#private"), "/admin/organizations/abc");
  for (const path of ["//evil.example", "https://evil.example", "/dashboard/../logout", "/dashboard/%2f%2fevil", "/login", "/invite", "/auth/session"]) {
    assert.equal(sessionReturnPath(path), null);
  }
});
