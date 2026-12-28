import test from "node:test";
import assert from "node:assert/strict";

import { checkoutMutationFields, checkoutOperation } from "./checkout-flow.ts";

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
  assert.equal(checkoutOperation({ kind: "settle", row }, false, false), "settlement");
  assert.equal(checkoutOperation({ kind: "cash", row: { ...row, periodId: null } }, false, false), "none");
});

test("checkout reconciliation uses the captured PIN and reason after the inputs are cleared or changed", () => {
  const data = new FormData();
  data.set("pin", "5614");
  data.set("reason", "  Erreur de saisie  ");
  const submitted = checkoutMutationFields(data, true, null);
  assert.deepEqual(submitted, { pin: "5614", reason: "Erreur de saisie", payment: null });
  for (const [value, payment] of [["cash", "cash"], ["later", "later"], ["card", null]]) {
    data.set("payment", value);
    assert.equal(checkoutMutationFields(data, true, null).payment, payment);
  }

  data.delete("pin");
  data.set("reason", "Different reason");
  assert.equal(checkoutMutationFields(data, false, submitted), submitted);
});
