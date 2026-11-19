import test from "node:test";
import assert from "node:assert/strict";
import { callbackResponse } from "../../../test-support/callback-route-fixture.mjs";
import { SESSION_REVISION_COOKIE } from "./session-revision.ts";

test("successful callback rotates the cross-tab session marker on the session redirect", async () => {
  const revisions = [];
  for (const protocol of ["https", "http"]) {
    const response = await callbackResponse(`${protocol}://gymtrack.example/auth/callback?code=synthetic-success`);
    assert.equal(response.status, 307);
    assert.equal(response.headers.get("location"), `${protocol}://gymtrack.example/start`);
    assert.equal(response.cookies.get("sb-synthetic-auth-token").value, "synthetic-new-session");
    const cookie = response.cookies.get(SESSION_REVISION_COOKIE);
    assert.match(cookie.value, /^[a-f0-9-]{36}$/);
    assert.equal(cookie.path, "/");
    assert.equal(cookie.httpOnly, false);
    assert.equal(cookie.sameSite, "lax");
    assert.equal(cookie.secure, protocol === "https");
    revisions.push(cookie.value);
  }
  assert.notEqual(revisions[0], revisions[1]);
});

test("missing or failed callback code cannot establish a new session revision", async () => {
  for (const query of ["", "?code=synthetic-failure"]) {
    const response = await callbackResponse(`https://gymtrack.example/auth/callback${query}`);
    assert.equal(response.status, 400);
    assert.equal(response.cookies.get(SESSION_REVISION_COOKIE), undefined);
    assert.equal(response.cookies.get("sb-synthetic-auth-token"), undefined);
  }
});
