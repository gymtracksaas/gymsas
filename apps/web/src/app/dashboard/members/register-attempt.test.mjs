import assert from "node:assert/strict";
import test from "node:test";

import * as registration from "./register-attempt.ts";

const key = "00000000-0000-4000-8000-000000000001";
const scope = "actor-organization";

function sessionStorage() {
  const entries = new Map();
  return {
    getItem: name => entries.get(name) ?? null,
    setItem: (name, value) => entries.set(name, value),
    removeItem: name => entries.delete(name),
  };
}

test("a wrong cash code cannot discard the key of an earlier possibly committed attempt", () => {
  const storage = sessionStorage();
  assert.equal(registration.saveRegistrationAttempt(storage, scope, key), true);
  const resumed = registration.readRegistrationAttempt(storage, scope);
  assert.equal(resumed, key);
  registration.clearRejectedRegistrationAttempt(storage, scope, key, { priorOutcomeUnknown: true });
  assert.equal(registration.readRegistrationAttempt(storage, scope), key);
  assert.equal(registration.acknowledgeRegistrationAttempt(storage, scope, key), true);
});

test("a definitive rejection of a fresh attempt does not leave a recovery marker", () => {
  const storage = sessionStorage();
  assert.equal(registration.saveRegistrationAttempt(storage, scope, key), true);
  registration.clearRejectedRegistrationAttempt(storage, scope, key, { priorOutcomeUnknown: false });
  assert.equal(registration.readRegistrationAttempt(storage, scope), null);
});
