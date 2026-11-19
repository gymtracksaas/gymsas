import test from "node:test";
import assert from "node:assert/strict";

import {
  createIdempotencyKey,
  isIdempotencyKey,
  payloadFingerprint,
} from "./idempotency.ts";

test("generated keys are distinct UUIDs", () => {
  const first = createIdempotencyKey();
  const second = createIdempotencyKey();
  assert.equal(isIdempotencyKey(first), true, first);
  assert.equal(isIdempotencyKey(second), true, second);
  assert.notEqual(first, second);
});

test("isIdempotencyKey rejects malformed values", () => {
  for (const value of [
    "",
    "not-a-uuid",
    "00000000-0000-4000-8000-00000000000",
    "00000000-0000-0000-8000-000000000000",
    "x".repeat(36),
  ]) {
    assert.equal(isIdempotencyKey(value), false, value);
  }
});

test("the payload fingerprint is stable and changes with any field", () => {
  const values = {
    fullName: "Salma El Amrani",
    email: "salma@example.ma",
    phone: "+212612345678",
    gymName: "Atlas Gym",
  };
  assert.equal(payloadFingerprint(values), payloadFingerprint({ ...values }));
  for (const field of ["fullName", "email", "phone", "gymName"]) {
    assert.notEqual(
      payloadFingerprint(values),
      payloadFingerprint({ ...values, [field]: "changed" }),
      field,
    );
  }
});
