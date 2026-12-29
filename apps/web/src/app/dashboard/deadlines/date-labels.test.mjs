import test from "node:test";
import assert from "node:assert/strict";

import {
  deadlineDateLabels,
  paymentLabels,
} from "./contracts.ts";

test("deadlineDateLabels maps each Échéances view to its exact date meaning", () => {
  assert.equal(deadlineDateLabels.today, "Valable jusqu’au");
  assert.equal(deadlineDateLabels.upcoming, "Valable jusqu’au");
  assert.equal(deadlineDateLabels.expired, "Expiré le");
  assert.equal(deadlineDateLabels.overdue, "Paiement dû le");
});

test("paymentLabels name each payment state and never call a review or an exemption late", () => {
  assert.deepEqual(paymentLabels, {
    paid: "Payé",
    unpaid: "Non payé",
    overdue: "Non payé",
    exempt: "Gratuit",
    review: "Règlement non enregistré",
  });
  assert.doesNotMatch(paymentLabels.review, /retard/i);
  assert.doesNotMatch(paymentLabels.exempt, /dû|payer|retard/i);
});
