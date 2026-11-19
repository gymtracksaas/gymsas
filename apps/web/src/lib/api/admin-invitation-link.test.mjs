import test from "node:test";
import assert from "node:assert/strict";

import {
  INVITATION_INVITE_PATH,
  buildOwnerInvitationLink,
  formatInvitationExpiry,
  isInvitationTokenShape,
  normalizeAdminOrigin,
} from "./admin-invitation-link.ts";

// A real GYM-27 issuance: randomBytes(32).toString("base64url") === 43 chars.
const TOKEN = "kZ7Yq3nVx0LpA9rTbWm2cHdF5jNs8QgR1uEeI4oPlZ6";

test("the token fixture matches the real GYM-27 base64url length", () => {
  assert.equal(
    TOKEN.length,
    43,
    `the fixture must match the documented 43-character base64url shape, got ${TOKEN.length}`,
  );
});

test("the one-time link is a fragment on the browser origin, never a query", () => {
  const link = buildOwnerInvitationLink("https://app.example.test", TOKEN);
  assert.equal(link, `https://app.example.test${INVITATION_INVITE_PATH}#token=${TOKEN}`);

  const parsed = new URL(link);
  assert.equal(parsed.origin, "https://app.example.test");
  assert.equal(parsed.pathname, "/invite");
  assert.equal(parsed.search, "", "the token must never appear in the query string");
  assert.equal(parsed.searchParams.toString(), "");
  assert.equal(parsed.hash, `#token=${TOKEN}`);
});

test("no query token, no server URL, no auth-callback token in any generated link", () => {
  // `example.test` is an RFC 2606 reserved TLD that cannot resolve, so even a
  // mistaken live call could not reach anything.
  for (const origin of [
    "https://app.example.test",
    "http://preview.app.example.test:3000",
    "https://app.example.test/",
    "  https://app.example.test  ",
  ]) {
    const link = buildOwnerInvitationLink(origin, TOKEN);
    assert.ok(link, `expected a link for origin ${JSON.stringify(origin)}`);
    assert.equal(link.includes("?"), false, "no query string at all");
    assert.equal(link.includes("?token="), false);
    assert.equal(link.includes("/auth/callback"), false);
    assert.equal(link.includes("NEXT_PUBLIC_API_URL"), false);
    // The only place the token appears is the fragment.
    assert.equal(link.split("#token=").length, 2);
  }
});

test("the API base URL is never accepted as a link origin", () => {
  assert.equal(normalizeAdminOrigin("https://api.example.test/v1/admin"), null);
  assert.equal(buildOwnerInvitationLink("https://api.example.test/v1/admin", TOKEN), null);
});

test("origins that are not plain http(s) origins are rejected", () => {
  for (const bad of [
    "",
    "   ",
    "app.example.test",
    "javascript:alert(1)",
    "data:text/html,x",
    "//evil.example",
    "https://user:pass@app.example.test",
    "https://app.example.test?next=/admin",
    "https://app.example.test#token=stale",
    42,
    null,
    undefined,
    {},
  ]) {
    assert.equal(
      normalizeAdminOrigin(bad),
      null,
      `expected ${JSON.stringify(bad)} to be rejected`,
    );
    assert.equal(buildOwnerInvitationLink(bad, TOKEN), null);
  }
});

test("only a 43-character base64url token is accepted; drift yields no link", () => {
  assert.equal(buildOwnerInvitationLink("https://app.example.test", TOKEN) !== null, true);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", `${TOKEN}x`), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", TOKEN.slice(0, 42)), null);
  // A token carrying a query separator could otherwise escape the fragment.
  assert.equal(buildOwnerInvitationLink("https://app.example.test", `${TOKEN}?a=b`), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", `${TOKEN}&a=b`), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", `${TOKEN}#b`), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", "not base64url!"), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", ""), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", null), null);
  assert.equal(buildOwnerInvitationLink("https://app.example.test", 12345), null);
});

test("token shape check accepts base64url only", () => {
  assert.equal(isInvitationTokenShape(TOKEN), true);
  assert.equal(isInvitationTokenShape("abc-DEF_123"), true);
  assert.equal(isInvitationTokenShape("abc.def"), false);
  assert.equal(isInvitationTokenShape("abc def"), false);
  assert.equal(isInvitationTokenShape(""), false);
  assert.equal(isInvitationTokenShape(null), false);
});

test("expiry formatting is deterministic and UTC, so server and client agree", () => {
  assert.equal(formatInvitationExpiry("2026-10-03T09:30:00.000Z"), "2026-10-03 09:30 UTC");
  assert.equal(formatInvitationExpiry("not-a-date"), "an unknown date");
  assert.equal(formatInvitationExpiry(""), "an unknown date");
  assert.equal(formatInvitationExpiry(null), "an unknown date");
});
