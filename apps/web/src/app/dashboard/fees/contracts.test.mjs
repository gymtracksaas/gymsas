import test from "node:test";
import assert from "node:assert/strict";
import { decimalFeePrice, feePriceText, feeSubmitLabel, feeTerms, feePageResponse } from "./contracts.ts";

const org = "00000000-0000-4000-8000-000000000001";
const fee = { id: "00000000-0000-4000-8000-000000000002", organizationId: org, name: "Carte", priceMinor: "2000",
  required: false, repeatable: true, active: true };

test("fees use exact positive MAD minor units without rounding", () => {
  assert.equal(decimalFeePrice("20,50"), "2050");
  assert.equal(decimalFeePrice("0.01"), "1");
  assert.equal(feePriceText("2050"), "20.50");
  for (const invalid of ["", "0", "-1", "2.001", "1e3"]) assert.equal(decimalFeePrice(invalid), null);
  assert.equal(feeTerms({ ...fee, required: "true" }), null);
});

test("the button names a stop or a restart only when the state changes", () => {
  assert.equal(feeSubmitLabel(undefined, true), "Enregistrer");
  assert.equal(feeSubmitLabel(true, true), "Enregistrer");
  assert.equal(feeSubmitLabel(false, false), "Enregistrer");
  assert.equal(feeSubmitLabel(true, false), "Arrêter le frais");
  assert.equal(feeSubmitLabel(false, true), "Réactiver le frais");
});

test("fee list validates tenant, price and a bounded page", () => {
  const validate = feePageResponse(org, 0);
  assert.deepEqual(validate({ items: [fee], limit: 25, offset: 0, hasMore: false }).items, [fee]);
  assert.throws(() => validate({ items: [{ ...fee, organizationId: fee.id }], limit: 25, offset: 0, hasMore: false }));
  assert.throws(() => validate({ items: [{ ...fee, priceMinor: "0" }], limit: 25, offset: 0, hasMore: false }));
});
