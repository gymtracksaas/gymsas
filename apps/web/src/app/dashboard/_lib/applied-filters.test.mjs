import assert from "node:assert/strict";
import test from "node:test";

import { hasAppliedFilter } from "./applied-filters.ts";

test("only a filled filter counts as applied, never the gym, the page or a blank value", () => {
  for (const params of [
    {},
    { organization: "gym", offset: "25", afterId: "a", beforeId: "b", created: "plan", memberOffset: "10", other: "x" },
    { q: "", siteId: "", status: undefined, reversal: "" },
    { q: "   " },
    { q: [] },
  ]) assert.equal(hasAppliedFilter(params), false, JSON.stringify(params));
  for (const params of [
    { q: "Amina" },
    { siteId: "site" },
    { status: "unknown" },
    { memberId: "member" },
    { memberQ: "Amina" },
    { reversal: "active" },
    { recordedByAuthUserId: "user" },
    { receivedFrom: "2026-02-31" },
    { receivedTo: "2026-02-01" },
    { actorAuthUserId: "user" },
    { category: "member" },
    { from: "2026-12-01" },
    { to: "2026-12-28" },
    { member: "124" },
    { status: ["", "active"] },
  ]) assert.equal(hasAppliedFilter({ organization: "gym", offset: "25", ...params }), true, JSON.stringify(params));
});

test("the coverage filter counts only when it has a value", () => {
  assert.equal(hasAppliedFilter({ organization: "gym", coverage: "" }), false);
  assert.equal(hasAppliedFilter({ organization: "gym", coverage: "none" }), true);
});
