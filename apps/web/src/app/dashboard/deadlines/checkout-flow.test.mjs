import test from "node:test";
import assert from "node:assert/strict";

import { checkoutMutationFields, checkoutOperation } from "./checkout-flow.ts";

const row = { membershipId: "00000000-0000-4000-8000-000000000001", periodId: "00000000-0000-4000-8000-000000000002" };

test("each task keeps its own operation", () => {
  assert.equal(checkoutOperation({ kind: "code" }), "code");
  assert.equal(checkoutOperation({ kind: "renew", row }), "renewal");
  assert.equal(checkoutOperation({ kind: "cash", row }), "collection");
  assert.equal(checkoutOperation({ kind: "settle", row }), "settlement");
  assert.equal(checkoutOperation({ kind: "cash", row: { ...row, periodId: null } }), "none");
});

test("checkout reconciliation uses the captured PIN after the inputs are cleared or changed", () => {
  const data = new FormData();
  data.set("pin", "5614");
  const submitted = checkoutMutationFields(data, true, null);
  assert.deepEqual(submitted, { pin: "5614", payment: null });
  for (const [value, payment] of [["cash", "cash"], ["later", "later"], ["card", null]]) {
    data.set("payment", value);
    assert.equal(checkoutMutationFields(data, true, null).payment, payment);
  }

  data.delete("pin");
  data.set("payment", "cash");
  assert.equal(checkoutMutationFields(data, false, submitted), submitted);
});

test("a retry after a lost answer keeps the changed price, even when the right was removed meanwhile", () => {
  const priceChange = { price: "250.00", reason: "Famille du coach" };
  const data = new FormData();
  data.set("payment", "cash");
  const submitted = checkoutMutationFields(data, false, null, priceChange);
  assert.deepEqual(submitted, { pin: null, payment: "cash", priceChange });
  assert.deepEqual(checkoutMutationFields(data, false, submitted, undefined).priceChange, priceChange);
  assert.equal("priceChange" in checkoutMutationFields(data, false, null), false);
});
