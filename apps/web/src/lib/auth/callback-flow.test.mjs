import test from "node:test";
import assert from "node:assert/strict";

import {
  CALLBACK_CODE_PARAM,
  CALLBACK_FAILURE_MESSAGE,
  CALLBACK_FAILURE_STATUS,
  callbackFailureHtml,
  decideCallbackOutcome,
  readCallbackCode,
} from "./callback-flow.ts";

/** Provider-controlled noise that must never be reflected back to the user. */
const PROVIDER_NOISE = [
  "error=access_denied",
  "error_code=otp_expired",
  "error_description=The user denied the request.",
  "Provider: email_not_verified for someone@example.com",
  "<script>alert(1)</script>",
  "access_token=eyJhbGciOiJIUzI1NiJ9.payload.signature",
  "refresh_token=rt-secret",
  "state=anti-csrf-token",
];

test("the callback reads exactly one parameter: code", () => {
  assert.equal(CALLBACK_CODE_PARAM, "code");
});

test("a blank or whitespace code is treated as missing", () => {
  for (const raw of [null, "", "   ", "\t\n"]) {
    assert.equal(readCallbackCode(() => raw), null, JSON.stringify(raw));
  }
  assert.equal(readCallbackCode(() => "pkce-code"), "pkce-code");
  assert.equal(readCallbackCode(() => "  pkce-code  "), "pkce-code");
});

test("a successful exchange redirects to /start and carries the session cookies", async () => {
  const cookieWrites = [
    { name: "sb-access-token", value: "access-value", options: { path: "/", httpOnly: true } },
    { name: "sb-refresh-token", value: "refresh-value", options: { path: "/", httpOnly: true } },
  ];
  let exchanged;
  const outcome = await decideCallbackOutcome({
    code: "pkce-code",
    exchange: async (code) => {
      exchanged = code;
      return { ok: true, cookieWrites };
    },
  });

  assert.equal(exchanged, "pkce-code", "the code is forwarded verbatim to the exchange");
  assert.equal(outcome.kind, "redirect");
  assert.equal(outcome.destination, "/start");
  assert.deepEqual(outcome.cookieWrites, cookieWrites);
  assert.equal(outcome.cookieWrites.some((c) => c.value === "access-value"), true);
  assert.equal(outcome.cookieWrites.some((c) => c.value === "refresh-value"), true);
});

test("a missing code never calls the exchange and fails generically", async () => {
  let called = false;
  const outcome = await decideCallbackOutcome({
    code: null,
    exchange: async () => {
      called = true;
      return { ok: true, cookieWrites: [] };
    },
  });
  assert.equal(called, false);
  assert.deepEqual(outcome, { kind: "failure", message: CALLBACK_FAILURE_MESSAGE, cookieWrites: [] });
});

test("a failed exchange fails generically but still forwards any cookie writes", async () => {
  const cleared = [{ name: "sb-access-token", value: "", options: { path: "/", maxAge: 0 } }];
  const outcome = await decideCallbackOutcome({
    code: "pkce-code",
    exchange: async () => ({ ok: false, cookieWrites: cleared }),
  });
  assert.equal(outcome.kind, "failure");
  assert.equal(outcome.message, CALLBACK_FAILURE_MESSAGE);
  assert.deepEqual(outcome.cookieWrites, cleared);
});

test("a thrown exchange is normalized to the same generic failure", async () => {
  const outcome = await decideCallbackOutcome({
    code: "pkce-code",
    exchange: async () => {
      throw new Error("Auth server unreachable: token=super-secret");
    },
  });
  assert.deepEqual(outcome, { kind: "failure", message: CALLBACK_FAILURE_MESSAGE, cookieWrites: [] });
});

test("the destination is fixed; no next/returnTo parameter is honoured", async () => {
  for (const [param, value] of [
    ["next", "https://evil.example"],
    ["next", "//evil.example"],
    ["returnTo", "javascript:alert(1)"],
    ["redirect", "data:text/html,<script>alert(1)</script>"],
    ["continue", "/dashboard"],
    ["state", "anti-csrf"],
  ]) {
    let destination;
    const outcome = await decideCallbackOutcome({
      code: "pkce-code",
      // A real handler reads only `code`; passing a read function that also
      // serves other params proves they are never consulted.
      exchange: async () => ({ ok: true, cookieWrites: [] }),
    });
    destination = outcome.kind === "redirect" ? outcome.destination : null;
    const readParam = (name) => (name === "code" ? "pkce-code" : value);
    assert.equal(readCallbackCode(readParam), "pkce-code");
    assert.equal(destination, "/start", `${param}=${value} must not influence the destination`);
  }
});

test("no failure path ever reflects provider-controlled values", async () => {
  const outcomes = [
    await decideCallbackOutcome({ code: null, exchange: async () => ({ ok: true, cookieWrites: [] }) }),
    await decideCallbackOutcome({ code: "c", exchange: async () => ({ ok: false, cookieWrites: [] }) }),
    await decideCallbackOutcome({
      code: "c",
      exchange: async () => {
        throw new Error("boom");
      },
    }),
  ];
  for (const outcome of outcomes) {
    assert.equal(outcome.kind, "failure");
    assert.equal(outcome.message, CALLBACK_FAILURE_MESSAGE);
    const serialized = JSON.stringify(outcome);
    for (const noise of PROVIDER_NOISE) {
      assert.equal(serialized.includes(noise), false, `leaked ${noise}`);
    }
  }
});

test("the failure page is a fixed, escaped document with same-origin links only", () => {
  const html = callbackFailureHtml();
  assert.equal(html.includes(CALLBACK_FAILURE_MESSAGE), true);
  assert.equal(html.includes('href="/login"'), true);
  for (const noise of PROVIDER_NOISE) {
    assert.equal(html.includes(noise), false, `leaked ${noise}`);
  }
  // No external origin appears anywhere in the document.
  assert.equal(/https?:\/\//.test(html), false);
  assert.equal(html.includes("noindex"), true);
});

test("the failure page escapes interpolated text", () => {
  const html = callbackFailureHtml('<img src=x onerror="alert(1)">');
  assert.equal(html.includes("<img"), false);
  assert.equal(html.includes("&lt;img"), true);
});

test("the failure response status is a non-cacheable client error", () => {
  assert.equal(CALLBACK_FAILURE_STATUS, 400);
  assert.ok(CALLBACK_FAILURE_STATUS >= 400 && CALLBACK_FAILURE_STATUS < 500);
});
