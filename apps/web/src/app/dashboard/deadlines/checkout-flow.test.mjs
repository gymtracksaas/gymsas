import test from "node:test";
import assert from "node:assert/strict";

import { checkoutOperation } from "./checkout-flow.ts";

const row = { membershipId: "00000000-0000-4000-8000-000000000001", periodId: "00000000-0000-4000-8000-000000000002" };

test("a started correction routes to the reversal for every task kind", () => {
  assert.equal(checkoutOperation({ kind: "code" }, true, true), "code");
  assert.equal(checkoutOperation({ kind: "cash", row }, true, true), "correction");
  assert.equal(checkoutOperation({ kind: "renew", row }, true, true), "correction");
  assert.equal(checkoutOperation({ kind: "renew", row }, true, false), "renewal",
    "a correction without a recorded receipt cannot reverse anything");
});

test("an uncorrected task keeps its own operation", () => {
  assert.equal(checkoutOperation({ kind: "renew", row }, false, false), "renewal");
  assert.equal(checkoutOperation({ kind: "renew", row }, false, true), "renewal");
  assert.equal(checkoutOperation({ kind: "cash", row }, false, false), "collection");
  assert.equal(checkoutOperation({ kind: "cash", row }, false, true), "collection");
  assert.equal(checkoutOperation({ kind: "cash", row: { ...row, periodId: null } }, false, false), "none");
});
