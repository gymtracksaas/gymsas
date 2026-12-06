import test from "node:test";
import assert from "node:assert/strict";

import {
  createSubmissionDeadline,
  SUBMISSION_DEADLINE_MS,
} from "./deadline.ts";

test("the deadline aborts the signal and reports expiry", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deadline = createSubmissionDeadline(20);
  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(19);
  assert.equal(deadline.signal.aborted, false);
  t.mock.timers.tick(1);
  assert.equal(deadline.signal.aborted, true);
  assert.equal(deadline.expired(), true);
  deadline.dispose();
});

test("dispose cancels the timer before expiry", (t) => {
  t.mock.timers.enable({ apis: ["setTimeout"] });
  const deadline = createSubmissionDeadline(50);
  deadline.dispose();
  t.mock.timers.tick(50);
  assert.equal(deadline.signal.aborted, false);
  assert.equal(deadline.expired(), false);
});

test("the default browser deadline leaves room for the 10 s upstream timeout", () => {
  assert.ok(SUBMISSION_DEADLINE_MS > 10_000);
});
