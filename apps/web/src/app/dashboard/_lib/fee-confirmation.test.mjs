import test from "node:test";
import assert from "node:assert/strict";
import { feeQuantities, parseFeeConfirmation, postedFees, parsePaidFees, feesTotal } from "./fee-confirmation.ts";
import { receiptPriceLines } from "../deadlines/receipt.ts";

const id = "00000000-0000-4000-8000-000000000001";
const version = "a".repeat(64);
const candidate = { id, name: "Casier", priceMinor: "3000", required: false, repeatable: true, noPayment: true };
const fee = { id, name: "Casier", quantity: 2, unitMinor: "3000", amountMinor: "6000" };

test("fee confirmation preserves bounded terms and exact quantities, refuses malformed totals", () => {
  assert.deepEqual(parseFeeConfirmation({ choices: [candidate], version }).choices, [candidate]);
  assert.throws(() => parseFeeConfirmation({ choices: [candidate,candidate], version }));
  assert.deepEqual(parsePaidFees([fee]), [fee]);
  assert.throws(() => parsePaidFees([{ ...fee, amountMinor: "5999" }]));
  assert.equal(feesTotal([fee]), 6000n);
  const data = new FormData();
  data.set("feeSelections", JSON.stringify([{id,quantity:2}]));
  data.set("feeVersion",version);
  data.set("feeAmountMinor","6000");
  assert.deepEqual(postedFees(data), { feeSelections: [{id,quantity:2}], feeVersion: version, feeAmountMinor:"6000" });
  data.set("feeAmountMinor","-1");
  assert.equal(postedFees(data), null);
});

test("chosen fees survive a new price or payment, required fees stay and removed fees leave", () => {
  const other = "00000000-0000-4000-8000-000000000002";
  const once = { ...candidate, id: other, required: true, repeatable: false };
  assert.deepEqual(feeQuantities([candidate, once], {}), { [id]: 0, [other]: 1 });
  assert.deepEqual(feeQuantities([{ ...candidate, priceMinor: "4000" }, once], { [id]: 3, [other]: 4 }), { [id]: 3, [other]: 1 });
  assert.deepEqual(feeQuantities([once], { [id]: 3, [other]: 0 }), { [other]: 1 });
});

test("a mixed or standalone fee receipt never labels extras as membership income", () => {
  const insurance = { priceMinor:"10000",kind:"once",startsOn:"2026-12-30",endsOn:null,membershipPaid:true };
  const mixed = receiptPriceLines({ insurance, fees:[fee], membershipPaid:true, amountMinor:"36000" });
  assert.ok(mixed.some(([label,amount]) => label === "Abonnement" && amount.includes("200,00")));
  assert.ok(mixed.some(([label,amount]) => label.includes("2 ×") && amount.includes("60,00")));
  const standalone = receiptPriceLines({ fees:[fee],membershipPaid:false,amountMinor:"6000" });
  assert.ok(standalone.some(([label,amount]) => label==="Abonnement" && amount==="Non encaissé dans ce reçu"));
});
