import test from "node:test";
import assert from "node:assert/strict";

import { submitSignup } from "./signup-submit.ts";
import { SIGNUP_CONFIRMATION_MESSAGE, SIGNUP_GENERIC_ERROR } from "./auth-flow.ts";

const TOKEN = "e".repeat(43);
const ORIGIN = "https://gymtrack.example";

/** Stubbed Supabase Auth. Records the exact credentials it was called with. */
function stubSupabase(result) {
  const calls = [];
  return {
    calls,
    client: {
      auth: {
        async signUp(credentials) {
          calls.push(credentials);
          if (result instanceof Error) throw result;
          return result;
        },
      },
    },
  };
}

const sessionResult = { data: { session: { access_token: "x" } }, error: null };
const confirmationResult = { data: { session: null }, error: null };

test("signUp is invoked once with the submitted email, password and the app callback", async () => {
  const supabase = stubSupabase(sessionResult);
  const result = await submitSignup({
    email: "new.owner@example.com",
    password: "correct horse battery staple",
    origin: ORIGIN,
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });

  assert.equal(supabase.calls.length, 1);
  assert.deepEqual(supabase.calls[0], {
    email: "new.owner@example.com",
    password: "correct horse battery staple",
    options: { emailRedirectTo: `${ORIGIN}/auth/callback` },
  });
  assert.deepEqual(result, { kind: "session-established", destination: "/invite" });
});

test("the credentials passed to signUp contain no invitation token and no return target", async () => {
  const supabase = stubSupabase(confirmationResult);
  await submitSignup({
    email: "new.owner@example.com",
    password: "hunter2hunter2",
    origin: ORIGIN,
    // A pending invitation exists and must be picked up from browser state
    // afterwards, never smuggled into the provider redirect.
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });

  const serialized = JSON.stringify(supabase.calls[0]);
  assert.equal(serialized.includes(TOKEN), false);
  assert.equal(serialized.includes("token"), false);
  assert.equal(serialized.includes("?"), false);
  assert.equal(serialized.includes("#"), false);
  const redirect = supabase.calls[0].options.emailRedirectTo;
  assert.equal(new URL(redirect).pathname, "/auth/callback");
  assert.equal(new URL(redirect).search, "");
  assert.equal(new URL(redirect).hash, "");
});

test("a pending invitation makes the post-session destination /invite", async () => {
  const supabase = stubSupabase(sessionResult);
  const result = await submitSignup({
    email: "new.owner@example.com",
    password: "hunter2hunter2",
    origin: ORIGIN,
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });
  assert.deepEqual(result, { kind: "session-established", destination: "/invite" });
});

test("direct account creation without a pending invitation never calls Auth", async () => {
  const supabase = stubSupabase(sessionResult);
  const result = await submitSignup({
    email: "new.owner@example.com", password: "hunter2hunter2", origin: ORIGIN,
    hasPendingInvitation: false, supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });
  assert.equal(result.kind, "failed");
  assert.deepEqual(supabase.calls, []);
});

for (const status of ["invalid", "unavailable"]) {
  test(`a ${status} invitation cannot create an Auth identity`, async () => {
    const supabase = stubSupabase(sessionResult);
    const result = await submitSignup({
      email: "new.owner@example.com", password: "hunter2hunter2", origin: ORIGIN,
      hasPendingInvitation: true, supabase: supabase.client,
      verifyInvitation: async () => status,
    });
    assert.equal(result.kind, "failed");
    assert.deepEqual(supabase.calls, []);
  });
}

test("confirmation required is reported with neutral, provider-safe copy", async () => {
  const supabase = stubSupabase(confirmationResult);
  const result = await submitSignup({
    email: "new.owner@example.com",
    password: "hunter2hunter2",
    origin: ORIGIN,
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });
  assert.deepEqual(result, {
    kind: "confirmation-required",
    message: "Si une confirmation est nécessaire, consultez votre e-mail pour continuer.",
  });
  assert.equal(result.kind === "confirmation-required" && result.message, SIGNUP_CONFIRMATION_MESSAGE);
});

test("a provider error is collapsed to one generic message and never reveals the provider text", async () => {
  const providerErrors = [
    "User already registered",
    "A user with this email address has already been registered",
    "Email not confirmed",
    "Signup is disabled",
    "Password should be at least 8 characters.",
  ];
  for (const message of providerErrors) {
    const supabase = stubSupabase({ data: { session: null }, error: { message } });
    const result = await submitSignup({
      email: "someone@example.com",
      password: "hunter2hunter2",
      origin: ORIGIN,
      hasPendingInvitation: true,
      supabase: supabase.client,
    verifyInvitation: async () => "eligible",
    });
    assert.deepEqual(result, { kind: "failed", message: SIGNUP_GENERIC_ERROR }, message);
    assert.equal(SIGNUP_GENERIC_ERROR.includes(message), false);
    assert.equal(SIGNUP_GENERIC_ERROR.includes("someone@example.com"), false);
  }
});

test("a thrown error from the auth client is collapsed to the same generic message", async () => {
  const supabase = stubSupabase(new Error("network request failed for someone@example.com"));
  const result = await submitSignup({
    email: "someone@example.com",
    password: "hunter2hunter2",
    origin: ORIGIN,
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });
  assert.deepEqual(result, { kind: "failed", message: SIGNUP_GENERIC_ERROR });
});

test("a null session and no error is treated as confirmation required, never as success", async () => {
  const supabase = stubSupabase({ data: null, error: null });
  const result = await submitSignup({
    email: "new.owner@example.com",
    password: "hunter2hunter2",
    origin: ORIGIN,
    hasPendingInvitation: true,
    supabase: supabase.client,
    verifyInvitation: async () => "eligible",
  });
  assert.equal(result.kind, "confirmation-required");
});

test("a malformed origin cannot produce a provider redirect outside the callback path", async () => {
  for (const origin of ["https://gymtrack.example", "https://gymtrack.example/"]) {
    const supabase = stubSupabase(confirmationResult);
    await submitSignup({
      email: "a@b.test",
      password: "hunter2hunter2",
      origin,
      hasPendingInvitation: true,
      supabase: supabase.client,
    verifyInvitation: async () => "eligible",
    });
    assert.equal(
      supabase.calls[0].options.emailRedirectTo,
      `${origin.replace(/\/+$/, "")}/auth/callback`,
    );
  }
});
