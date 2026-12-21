import test from "node:test";
import assert from "node:assert/strict";

import { accessCheckOutcome, decideResume, HIDDEN_RECHECK_THRESHOLD_MS } from "./workspace-resume.ts";

const FINGERPRINT = "A".repeat(43);
const ORGANIZATION = "11111111-1111-4111-8111-111111111111";
const unchanged = (hiddenMs, overrides = {}) => decideResume({
  sameRevision: true, reloadPending: false, checkPending: false, hiddenMs, accessFingerprint: FINGERPRINT, ...overrides,
});

test("an unchanged return resumes below 60 seconds and checks access from 60 seconds", () => {
  assert.equal(HIDDEN_RECHECK_THRESHOLD_MS, 60_000);
  for (const hiddenMs of [0, 5_000, 30_000, 59_999]) assert.equal(unchanged(hiddenMs), "resume", `${hiddenMs} ms resumes`);
  for (const hiddenMs of [60_000, 61_000, 5 * 60_000]) assert.equal(unchanged(hiddenMs), "check", `${hiddenMs} ms checks`);
  assert.equal(unchanged(-1), "check", "a clock moved backwards is never trusted as a short return");
});

test("a changed session, a pending reload or a missing fingerprint keeps the safe reload", () => {
  assert.equal(unchanged(1_000, { sameRevision: false }), "reset");
  assert.equal(unchanged(1_000, { reloadPending: true }), "reset");
  assert.equal(unchanged(61_000, { accessFingerprint: undefined }), "reset");
  assert.equal(unchanged(1_000, { accessFingerprint: undefined }), "resume", "a brief return needs no fingerprint");
  assert.equal(unchanged(1_000, { checkPending: true }), "check", "a pending check is never skipped by a brief return");
});

test("only the same organization and fingerprint under the same session resume the view", () => {
  const expected = { organizationId: ORGANIZATION, accessFingerprint: FINGERPRINT };
  const valid = { kind: "valid", organizationId: ORGANIZATION.toUpperCase(), accessFingerprint: FINGERPRINT };
  assert.equal(accessCheckOutcome(valid, expected, true), "resume");
  assert.equal(accessCheckOutcome(valid, expected, false), "reset", "a session change during the check discards it");
  assert.equal(accessCheckOutcome({ ...valid, accessFingerprint: "B".repeat(43) }, expected, true), "reset");
  assert.equal(accessCheckOutcome({ ...valid, organizationId: "22222222-2222-4222-8222-222222222222" }, expected, true), "reset");
  assert.equal(accessCheckOutcome(valid, { ...expected, accessFingerprint: undefined }, true), "reset");
  for (const kind of ["reauthenticate", "denied", "changed"]) {
    assert.equal(accessCheckOutcome({ kind }, expected, true), "reset", `${kind} reloads through the safe path`);
  }
  assert.equal(accessCheckOutcome({ kind: "unavailable" }, expected, true), "retry", "an outage stays masked with retry");
  assert.equal(accessCheckOutcome({ kind: "unavailable" }, expected, false), "reset");
});
