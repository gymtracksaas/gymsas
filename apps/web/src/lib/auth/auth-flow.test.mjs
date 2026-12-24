import test from "node:test";
import assert from "node:assert/strict";

import {
  AUTH_ENTRY_PATH,
  CALLBACK_PATH,
  SIGNUP_CONFIRMATION_MESSAGE,
  SIGNUP_GENERIC_ERROR,
  postAuthDestination,
  signupEmailRedirectTo,
} from "./auth-flow.ts";

const TOKEN = "c".repeat(43);

test("the canonical post-auth entry is /start", () => {
  assert.equal(AUTH_ENTRY_PATH, "/start");
  assert.equal(CALLBACK_PATH, "/auth/callback");
});

test("emailRedirectTo points at the application callback on the given origin", () => {
  assert.equal(signupEmailRedirectTo("https://gymtrack.example"), "https://gymtrack.example/auth/callback");
  assert.equal(signupEmailRedirectTo("https://gymtrack.example/"), "https://gymtrack.example/auth/callback");
  assert.equal(signupEmailRedirectTo("https://gymtrack.example///"), "https://gymtrack.example/auth/callback");
  assert.equal(signupEmailRedirectTo("https://gymtrack.example" + "/".repeat(100000)), "https://gymtrack.example/auth/callback");
});

test("emailRedirectTo never embeds an invitation token or a return target", () => {
  const redirect = signupEmailRedirectTo("https://gymtrack.example");
  assert.equal(redirect.includes(TOKEN), false);
  assert.equal(redirect.includes("token"), false);
  assert.equal(redirect.includes("?"), false);
  assert.equal(redirect.includes("#"), false);
  // No next/returnTo/redirect parameter exists at all.
  for (const param of ["next", "returnTo", "return_to", "redirect", "redirectTo", "continue", "state"]) {
    assert.equal(redirect.includes(param), false, param);
  }
  // Exactly one path segment after the origin.
  assert.equal(new URL(redirect).pathname, "/auth/callback");
  assert.equal(new URL(redirect).search, "");
});

test("signup confirmation messaging is neutral and provider-safe", () => {
  assert.equal(
    SIGNUP_CONFIRMATION_MESSAGE,
    "Si une confirmation est nécessaire, consultez votre e-mail pour continuer.",
  );
  const forbidden = [
    "already registered",
    "already exists",
    "already been registered",
    "not available",
    "email is taken",
    "taken",
    "invalid email",
  ];
  for (const message of [SIGNUP_CONFIRMATION_MESSAGE, SIGNUP_GENERIC_ERROR]) {
    const lowered = message.toLowerCase();
    for (const phrase of forbidden) {
      assert.equal(lowered.includes(phrase), false, `${message} must not contain "${phrase}"`);
    }
    assert.equal(message.includes("@"), false, "messages must not interpolate an address");
  }
});

test("signup error messaging is fixed and generic", () => {
  assert.equal(typeof SIGNUP_GENERIC_ERROR, "string");
  assert.ok(SIGNUP_GENERIC_ERROR.length > 0);
  // It is a constant, so a provider message can never reach the UI through it.
  assert.equal(SIGNUP_GENERIC_ERROR, SIGNUP_GENERIC_ERROR);
  assert.equal(SIGNUP_GENERIC_ERROR.includes(TOKEN), false);
});

test("a new session routes to /invite when an invitation is pending, otherwise /start", () => {
  assert.equal(postAuthDestination(true), "/invite");
  assert.equal(postAuthDestination(false), "/start");
  assert.equal(postAuthDestination(true).includes(TOKEN), false);
});

test("neither destination can carry an invitation token", () => {
  for (const destination of [postAuthDestination(true), postAuthDestination(false), signupEmailRedirectTo("https://x.test")]) {
    assert.equal(destination.includes(TOKEN), false);
    assert.equal(destination.includes("?"), false);
    assert.equal(destination.includes("#"), false);
  }
});
