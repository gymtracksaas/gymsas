import test from "node:test";
import assert from "node:assert/strict";
import { logoutRequest, logoutResponse } from "../../../test-support/logout-route-fixture.mjs";
import { SESSION_REVISION_COOKIE } from "./session-revision.ts";

test("actual GET and POST logout handlers rotate a shared revision and clear the auth cookie", async () => {
  const revisions = [];
  for (const method of ["GET", "POST"]) {
    const response = await logoutResponse("https://gymtrack.example/logout?next=https://evil.example", method,
      { cookie: "sb-synthetic-auth-token=current" });
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "https://gymtrack.example/");
    const cookie = response.cookies.get(SESSION_REVISION_COOKIE);
    assert.match(cookie.value, /^[a-f0-9-]{36}$/);
    assert.equal(cookie.path, "/");
    assert.equal(cookie.httpOnly, false);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, "lax");
    assert.equal(response.cookies.get("sb-synthetic-auth-token").value, "");
    assert.equal(response.cookies.get("sb-synthetic-auth-token").maxAge, 0);
    assert.equal(response.cookies.get("gymtrack-session-return").maxAge, 0);
    revisions.push(cookie.value);
  }
  assert.notEqual(revisions[0], revisions[1]);
});

const LOGOUT_URL = "https://gymtrack.example/logout";
const SESSION = { cookie: "sb-synthetic-auth-token.0=device; sb-synthetic-auth-token.1=session; other=kept" };

function stubSignOut(t, outcomes) {
  const calls = [];
  const errors = t.mock.method(console, "error", () => undefined);
  globalThis.logoutSignOut = async (cookies, options) => {
    calls.push({ options, cookies: cookies.getAll() });
    return outcomes[calls.length - 1](cookies);
  };
  t.after(() => { delete globalThis.logoutSignOut; });
  return { calls, logs: () => errors.mock.calls.map(({ arguments: values }) => values) };
}

test("logout redirects and expires every auth cookie before the provider is called", async (t) => {
  const { calls, logs } = stubSignOut(t, [async () => ({ error: null })]);
  const { response, scheduled } = await logoutRequest(LOGOUT_URL, "POST", SESSION);
  assert.equal(response.status, 303);
  assert.equal(calls.length, 0, "the redirect never waits for the provider");
  for (const name of ["sb-synthetic-auth-token.0", "sb-synthetic-auth-token.1"]) {
    assert.equal(response.cookies.get(name).value, "");
    assert.equal(response.cookies.get(name).maxAge, 0);
    assert.equal(response.cookies.get(name).expires.getTime(), 0);
  }
  assert.equal(response.cookies.get("other"), undefined);

  assert.equal(scheduled.length, 1);
  await scheduled[0]();
  assert.deepEqual(calls, [{
    options: { scope: "local" },
    cookies: [{ name: "sb-synthetic-auth-token.0", value: "device" }, { name: "sb-synthetic-auth-token.1", value: "session" }],
  }], "only this device's session is revoked");
  assert.deepEqual(logs(), []);
});

test("logout without a session cookie schedules no revocation", async () => {
  const { response, scheduled } = await logoutRequest(LOGOUT_URL, "POST", { cookie: "other=kept" });
  assert.equal(response.status, 303);
  assert.deepEqual(scheduled, []);
});

const refreshThenFail = async (cookies) => {
  cookies.setAll([{ name: "sb-synthetic-auth-token.1", value: "refreshed-token", options: { path: "/", maxAge: 3600 } }]);
  return { error: new Error("revocation unavailable for device") };
};
const unreachable = async () => { throw new Error("provider unavailable for device"); };

test("a failed revocation is retried once with the same session and cannot restore a cookie", async (t) => {
  const { calls, logs } = stubSignOut(t, [refreshThenFail, async () => ({ error: null })]);
  const { response, scheduled } = await logoutRequest(LOGOUT_URL, "POST", SESSION);
  await scheduled[0]();
  assert.equal(calls.length, 2);
  assert.deepEqual(calls[1], calls[0], "the retry starts from the session the browser held");
  assert.equal(response.cookies.get("sb-synthetic-auth-token.1").value, "");
  assert.deepEqual(logs(), []);
});

test("a revocation that fails twice is logged without a token or an identity", async (t) => {
  const { calls, logs } = stubSignOut(t, [refreshThenFail, unreachable]);
  const { scheduled } = await logoutRequest(LOGOUT_URL, "POST", SESSION);
  await scheduled[0]();
  assert.equal(calls.length, 2);
  assert.deepEqual(logs(), [[JSON.stringify({ event: "gymtrack.web.logout.revocation", outcome: "failed", attempts: 2 })]]);
});
