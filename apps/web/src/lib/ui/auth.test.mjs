import test from "node:test";
import assert from "node:assert/strict";
import {
  SIGNUP_GENERIC_ERROR,
} from "../auth/auth-flow.ts";
import {
  LOGIN_FIELDS,
  SIGNUP_FIELDS,
  errorMessageFor,
  fieldsFor,
} from "./auth.ts";

test("fieldsFor serves the right field set to each screen", () => {
  assert.equal(fieldsFor("login"), LOGIN_FIELDS);
  assert.equal(fieldsFor("signup"), SIGNUP_FIELDS);
});

test("the sign-in error is one fixed neutral string for every failure", () => {
  const message = errorMessageFor("login");
  assert.equal(message, "Adresse e-mail ou mot de passe incorrect.");
  // It cannot enumerate accounts or leak provider detail, because it takes no
  // input at all: nothing about the submitted address can change it.
  assert.equal(errorMessageFor("login"), message);
  assert.equal(message.includes("@"), false);
  for (const forbidden of ["existe", "inconnu", "aucun compte", "user not found", "invalid credentials"]) {
    assert.equal(message.toLowerCase().includes(forbidden), false, forbidden);
  }
});

test("the sign-up error is the shared provider-safe message", () => {
  assert.equal(errorMessageFor("signup"), SIGNUP_GENERIC_ERROR);
  for (const forbidden of ["existe", "déjà", "already registered", "password should"]) {
    assert.equal(SIGNUP_GENERIC_ERROR.toLowerCase().includes(forbidden), false, forbidden);
  }
});
