import test from "node:test";
import assert from "node:assert/strict";

import { SIGNUP_CONFIRMATION_MESSAGE, SIGNUP_GENERIC_ERROR } from "../auth/auth-flow.ts";
import {
  LOGIN_FIELDS,
  SIGNUP_FIELDS,
  confirmationState,
  crossNavigation,
  errorMessageFor,
  fieldsFor,
  pageCopyFor,
  signedInNotice,
  submitLabel,
} from "./auth.ts";

/**
 * UI behaviour of `/login` and `/signup`, asserted on the view model the two forms
 * render from. The forms themselves cannot be rendered here (no DOM), so every
 * fact a screen reader or a keyboard user depends on — a label per field, an
 * autocomplete token, a pending wording — is asserted here instead.
 */

const SCREENS = [
  ["login", LOGIN_FIELDS],
  ["signup", SIGNUP_FIELDS],
];

test("every field on both screens has an id, a name, a label and an autocomplete token", () => {
  for (const [screen, fields] of SCREENS) {
    for (const field of fields) {
      assert.ok(field.id.length > 0, `${screen}: ${field.name} needs an id`);
      assert.ok(field.label.length > 0, `${screen}: ${field.name} needs a label`);
      assert.ok(field.name.length > 0, `${screen}: ${field.name} needs a name`);
      assert.ok(
        ["email", "current-password", "new-password"].includes(field.autoComplete),
        `${screen}: ${field.name} has an unusable autocomplete token`,
      );
      assert.equal(field.required, true, `${screen}: ${field.name} should stay required`);
    }
  }
});

test("field ids are unique within a screen, so every label binds one input", () => {
  for (const [screen, fields] of SCREENS) {
    const ids = fields.map((field) => field.id);
    assert.equal(new Set(ids).size, ids.length, `${screen} has duplicate field ids`);
    const names = fields.map((field) => field.name);
    assert.deepEqual([...names].sort(), ["email", "password"], screen);
  }
  // The two screens are rendered at different times, but they must not collide
  // with each other either.
  const all = [...LOGIN_FIELDS, ...SIGNUP_FIELDS].map((field) => field.id);
  assert.equal(new Set(all).size, all.length);
});

test("the sign-in password asks for the current password and the sign-up one for a new password", () => {
  const loginPassword = LOGIN_FIELDS.find((field) => field.type === "password");
  const signupPassword = SIGNUP_FIELDS.find((field) => field.type === "password");
  assert.equal(loginPassword.autoComplete, "current-password");
  assert.equal(signupPassword.autoComplete, "new-password");
  // Sign-in never imposes a length rule; sign-up keeps the 8-character floor.
  assert.equal(loginPassword.minLength, undefined);
  assert.equal(signupPassword.minLength, 8);
  assert.match(signupPassword.hint, /8 characters/i);
});

test("the email field on both screens is an email input with an email keyboard", () => {
  for (const [screen, fields] of SCREENS) {
    const email = fields.find((field) => field.name === "email");
    assert.equal(email.type, "email", screen);
    assert.equal(email.inputMode, "email", screen);
  }
});

test("fieldsFor serves the right field set to each screen", () => {
  assert.equal(fieldsFor("login"), LOGIN_FIELDS);
  assert.equal(fieldsFor("signup"), SIGNUP_FIELDS);
});

test("signup explains that the invitation email address is the one to use", () => {
  const copy = pageCopyFor("signup");
  assert.equal(copy.title, "Create account");
  assert.match(copy.lead, /invitation/i);
  assert.match(copy.note, /invitation/i);
  const emailField = SIGNUP_FIELDS.find((field) => field.name === "email");
  assert.match(emailField.label, /invited email address/i);
  assert.match(emailField.hint, /invitation was sent to/i);
});

test("sign-in keeps one heading, one lead, and a stated account constraint", () => {
  const copy = pageCopyFor("login");
  assert.equal(copy.title, "Sign in");
  assert.equal(copy.eyebrow, "Gymtrack Space");
  assert.ok(copy.lead.length > 0);
  assert.match(copy.note, /invited/i);
});

test("a submit in flight is described, not just visually disabled", () => {
  assert.equal(submitLabel("login", false), "Sign in");
  assert.equal(submitLabel("login", true), "Signing in…");
  assert.equal(submitLabel("signup", false), "Create account");
  assert.equal(submitLabel("signup", true), "Creating account…");
});

test("the sign-in error is one fixed neutral string for every failure", () => {
  const message = errorMessageFor("login");
  assert.equal(message, "Invalid email or password.");
  // It cannot enumerate accounts or leak provider detail, because it takes no
  // input at all: nothing about the submitted address can change it.
  assert.equal(errorMessageFor("login"), message);
  assert.equal(message.includes("@"), false);
  for (const forbidden of ["already registered", "user not found", "invalid credentials"]) {
    assert.equal(message.toLowerCase().includes(forbidden), false, forbidden);
  }
});

test("the sign-up error is the shared provider-safe message", () => {
  assert.equal(errorMessageFor("signup"), SIGNUP_GENERIC_ERROR);
  for (const forbidden of ["already registered", "already exists", "password should"]) {
    assert.equal(SIGNUP_GENERIC_ERROR.toLowerCase().includes(forbidden), false, forbidden);
  }
});

test("the confirmation-required state explains the next steps instead of leaving a message", () => {
  const confirmation = confirmationState("Check your inbox.");
  assert.equal(confirmation.label, "Confirmation required");
  assert.equal(confirmation.tone, "positive");
  assert.equal(confirmation.description, "Check your inbox.");
  assert.equal(confirmation.steps.length, 3);
  assert.match(confirmation.steps.join(" "), /confirmation email/i);
  assert.match(confirmation.steps.join(" "), /invitation/i);

  // An empty relay message falls back to the certified neutral copy instead of
  // rendering an empty explanation.
  assert.equal(confirmationState("").description, SIGNUP_CONFIRMATION_MESSAGE);
});

test("each screen offers a clear path to the other", () => {
  const fromLogin = crossNavigation("login");
  assert.match(fromLogin.prompt, /Starting a gym, or already invited/i);
  const loginHrefs = fromLogin.actions.map((action) => action.href);
  assert.ok(loginHrefs.includes("/book-demo"));
  assert.ok(loginHrefs.includes("/invite"), "an invitee needs a way to open their link");

  const fromSignup = crossNavigation("signup");
  assert.match(fromSignup.prompt, /already have a Gymtrack account/i);
  assert.deepEqual(
    fromSignup.actions.map((action) => action.href),
    ["/login", "/book-demo"],
  );
});

test("an already signed-in visitor is told where they are going", () => {
  assert.match(signedInNotice(), /already signed in/i);
  assert.match(signedInNotice(), /workspace/i);
});