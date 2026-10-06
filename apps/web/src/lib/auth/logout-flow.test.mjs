import test from "node:test";
import assert from "node:assert/strict";

import {
  LOGOUT_REDIRECT_STATUS,
  logoutRedirectDestination,
} from "./logout-flow.ts";

test("logout uses 303 See Other so POST is followed by GET", () => {
  assert.equal(LOGOUT_REDIRECT_STATUS, 303);
});

test("logout redirects to the public home page", () => {
  const destination = logoutRedirectDestination(
    "https://gymtrack.example/logout",
  );

  assert.equal(destination.pathname, "/");
  assert.equal(destination.search, "");
  assert.equal(destination.hash, "");
});

test("logout destination stays on the current origin", () => {
  const destination = logoutRedirectDestination(
    "https://dev.gymtrack.example/logout?next=https://evil.example",
  );

  assert.equal(destination.origin, "https://dev.gymtrack.example");
  assert.equal(destination.pathname, "/");
  assert.equal(destination.href.includes("evil.example"), false);
});