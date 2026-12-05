import test from "node:test";
import assert from "node:assert/strict";
import {
  conflictMessage,
  payloadTooLargeMessage,
  rateLimitMessage,
  serviceFailureMessage,
  unknownFieldMessage,
} from "./demo-request.ts";

test("fixed messages never include a submitted value", () => {
  assert.match(unknownFieldMessage(), /non pris en charge/i);
  assert.match(conflictMessage(), /déjà été utilisée/i);
  assert.match(payloadTooLargeMessage(), /trop volumineuse/i);
  assert.match(serviceFailureMessage(), /pas pu confirmer/i);
  assert.match(serviceFailureMessage(), /ne sera pas dupliquée/i);
  assert.equal(serviceFailureMessage().includes("@"), false);
});

test("rate limit copy reports bounded minutes", () => {
  assert.match(rateLimitMessage(30), /dans 1 minute/);
  assert.match(rateLimitMessage(600), /dans 10 minutes/);
  assert.match(rateLimitMessage(0), /dans 1 minute/);
});
