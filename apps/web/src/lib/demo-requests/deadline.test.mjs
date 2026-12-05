import test from "node:test";
import assert from "node:assert/strict";

import {
  createSubmissionDeadline,
  SUBMISSION_DEADLINE_MS,
} from "./deadline.ts";

test("the deadline aborts the signal and reports expiry", async () => {
  const deadline = createSubmissionDeadline(20);
  assert.equal(deadline.signal.aborted, false);
  // quarantine: #109 existing real-time sleep in test
  await new Promise((resolve) => setTimeout(resolve, 60));
  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.expired(), true);
  deadline.dispose();
});

test("dispose cancels the timer before expiry", async () => {
  const deadline = createSubmissionDeadline(50);
  deadline.dispose();
  // quarantine: #109 existing real-time sleep in test
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(deadline.signal.aborted, false);
  assert.equal(deadline.expired(), false);
});

test("the default browser deadline leaves room for the 10 s upstream timeout", () => {
  assert.ok(SUBMISSION_DEADLINE_MS > 10_000);
});
