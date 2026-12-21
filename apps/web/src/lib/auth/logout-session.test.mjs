import test from "node:test";
import assert from "node:assert/strict";
import { logoutResponse } from "../../../test-support/logout-route-fixture.mjs";
import { SESSION_REVISION_COOKIE } from "./session-revision.ts";

test("actual GET and POST logout handlers rotate a shared revision and clear the auth cookie", async () => {
  const revisions = [];
  for (const method of ["GET", "POST"]) {
    const response = await logoutResponse("https://gymtrack.example/logout?next=https://evil.example", method);
    assert.equal(response.status, 303);
    assert.equal(response.headers.get("location"), "https://gymtrack.example/");
    const cookie = response.cookies.get(SESSION_REVISION_COOKIE);
    assert.match(cookie.value, /^[a-f0-9-]{36}$/);
    assert.equal(cookie.path, "/");
    assert.equal(cookie.httpOnly, false);
    assert.equal(cookie.secure, true);
    assert.equal(cookie.sameSite, "lax");
    assert.equal(response.cookies.get("sb-synthetic-auth-token").maxAge, 0);
    revisions.push(cookie.value);
  }
  assert.notEqual(revisions[0], revisions[1]);
});

test("logout expires every auth cookie when revocation fails after a token refresh or throws", async (t) => {
  t.after(() => { delete globalThis.logoutSignOut; });
  const refreshThenFail = async (cookies) => {
    cookies.setAll([{ name: "sb-synthetic-auth-token.1", value: "refreshed", options: { path: "/", maxAge: 3600 } }]);
    return { error: new Error("revocation unavailable") };
  };
  const fail = async () => { throw new Error("provider unavailable"); };
  for (const [signOut, names] of [
    [refreshThenFail, ["sb-synthetic-auth-token.0", "sb-synthetic-auth-token.1"]],
    [fail, ["sb-synthetic-auth-token.0"]],
  ]) {
    globalThis.logoutSignOut = signOut;
    const response = await logoutResponse("https://gymtrack.example/logout", "POST",
      { cookie: "sb-synthetic-auth-token.0=stale" });
    assert.equal(response.status, 303);
    for (const name of names) {
      assert.equal(response.cookies.get(name).value, "");
      assert.equal(response.cookies.get(name).maxAge, 0);
    }
  }
});
