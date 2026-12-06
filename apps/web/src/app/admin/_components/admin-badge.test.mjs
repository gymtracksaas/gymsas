import assert from "node:assert/strict";
import test from "node:test";
import { lifecycleBadge, readinessBadge } from "./admin-badge-tone.ts";

test("Admin lifecycle badges pair the recorded status with its shared tone", () => {
  assert.deepEqual(
    ["provisioning", "active", "suspended"].map(status => {
      const badge = lifecycleBadge(status);
      return [badge.label, badge.tone];
    }),
    [["Provisioning", "caution"], ["Active", "positive"], ["Suspended", "critical"]],
  );
});

test("readiness labels distinguish actionable setup from readiness", () => {
  assert.deepEqual(readinessBadge(false), { label: "Needs setup", tone: "caution" });
  assert.deepEqual(readinessBadge(true), { label: "Ready", tone: "positive" });
});
