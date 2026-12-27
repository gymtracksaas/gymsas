import test from "node:test";
import assert from "node:assert/strict";

import {
  isBoundedDemoRequestBody,
  isDemoRequestBody,
  normalizeDemoValues,
  overBoundDemoFields,
  validateDemoValues,
} from "./validation.ts";

const VALID = {
  fullName: "  Salma   El Amrani ",
  email: "salma@example.ma",
  phone: "06 12 34 56 78",
  gymName: " Atlas   Gym ",
};

test("valid values pass and normalize whitespace", () => {
  const result = validateDemoValues(VALID);
  assert.equal(result.ok, true);
  assert.deepEqual(result.errors, {});
  assert.deepEqual(normalizeDemoValues(VALID), {
    fullName: "Salma El Amrani",
    email: "salma@example.ma",
    phone: "06 12 34 56 78",
    gymName: "Atlas Gym",
  });
});

test("blank fields are reported in French without echoing a value", () => {
  const result = validateDemoValues({ fullName: " ", email: "", phone: "", gymName: "" });
  assert.equal(result.ok, false);
  assert.match(result.errors.fullName, /Indiquez votre nom complet/i);
  assert.match(result.errors.email, /Indiquez votre adresse e-mail/i);
  assert.match(result.errors.phone, /Indiquez votre numéro de téléphone/i);
  assert.match(result.errors.gymName, /Indiquez le nom de votre salle/i);
  assert.equal(JSON.stringify(result.errors).includes("Salma"), false);
});

test("invalid email and phone are rejected", () => {
  const result = validateDemoValues({
    fullName: "Salma",
    email: "not-an-email",
    phone: "12345",
    gymName: "Atlas",
  });
  assert.equal(result.ok, false);
  assert.match(result.errors.email, /e-mail valide/i);
  assert.match(result.errors.phone, /téléphone valide/i);
});

test("over-long fields are rejected instead of truncated", () => {
  const result = validateDemoValues({
    ...VALID,
    fullName: "a".repeat(121),
    gymName: "b".repeat(151),
  });
  assert.match(result.errors.fullName, /trop long/i);
  assert.match(result.errors.gymName, /trop long/i);
});

test("the phone validator accepts Moroccan local and E.164 forms", () => {
  for (const phone of ["0612345678", "06.12.34.56.78", "612345678", "+212 (0)6 12 34 56 78", "+33 6 12 34 56 78"]) {
    assert.equal(validateDemoValues({ ...VALID, phone }).ok, true, phone);
  }
});

test("the phone validator enforces the raw 40-character bound inline", () => {
  const atBound = `+2126${" ".repeat(27)}12345678`;
  const overBound = `+2126${" ".repeat(28)}12345678`;
  assert.equal(atBound.length, 40);
  assert.equal(overBound.length, 41);
  assert.equal(validateDemoValues({ ...VALID, phone: atBound }).ok, true);
  const result = validateDemoValues({ ...VALID, phone: overBound });
  assert.equal(result.ok, false);
  assert.match(result.errors.phone, /trop long/i);

  // The bound applies to the raw value, before trimming.
  const spacedOverBound = `${" ".repeat(27)}+212612345678 `;
  const spacedAtBound = `${" ".repeat(26)}+212612345678 `;
  assert.equal(spacedOverBound.length, 41);
  assert.equal(spacedAtBound.length, 40);
  const spaced = validateDemoValues({ ...VALID, phone: spacedOverBound });
  assert.equal(spaced.ok, false);
  assert.match(spaced.errors.phone, /trop long/i);
  assert.equal(validateDemoValues({ ...VALID, phone: spacedAtBound }).ok, true);
});

test("isDemoRequestBody requires exactly the four approved string fields", () => {
  assert.equal(isDemoRequestBody(VALID), true);
  for (const value of [
    null,
    undefined,
    "text",
    [],
    [VALID],
    { ...VALID, status: "approved" },
    { ...VALID, consent: true },
    { fullName: "S", email: "s@e.ma", phone: "1", gymName: "G", id: "x" },
    { ...VALID, gymName: 4 },
  ]) {
    assert.equal(isDemoRequestBody(value), false, JSON.stringify(value));
  }
  const missing = { ...VALID };
  delete missing.email;
  assert.equal(isDemoRequestBody(missing), false);
  assert.equal(isDemoRequestBody({ ...VALID, email: "" }), true, "empty strings satisfy the shape; content is checked separately");
});

test("isBoundedDemoRequestBody rejects oversized strings", () => {
  assert.equal(isBoundedDemoRequestBody(VALID), true);
  assert.equal(
    isBoundedDemoRequestBody({ ...VALID, fullName: "a".repeat(121) }),
    false,
  );
  assert.equal(isBoundedDemoRequestBody({ ...VALID, phone: "1".repeat(41) }), false);
  assert.equal(isBoundedDemoRequestBody({ ...VALID, phone: "1".repeat(40) }), true);
});

test("overBoundDemoFields names the over-bound field so the relay can answer it", () => {
  assert.deepEqual(overBoundDemoFields(VALID), {});
  assert.deepEqual(overBoundDemoFields({ ...VALID, phone: "1".repeat(41) }), {
    phone: "TOO_LONG",
  });
  assert.deepEqual(
    overBoundDemoFields({ ...VALID, fullName: "a".repeat(121), gymName: "b".repeat(151) }),
    { fullName: "TOO_LONG", gymName: "TOO_LONG" },
  );
});
