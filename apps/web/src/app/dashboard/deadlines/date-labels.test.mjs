import test from "node:test";
import assert from "node:assert/strict";

import {
  dateMeaningLabels,
  deadlineDateLabels,
  paymentLabels,
} from "./contracts.ts";

test("dateMeaningLabels defines one name for each date", () => {
  assert.deepEqual(dateMeaningLabels, {
    membershipEnds: "Fin d'abonnement",
    renewalFrom: "Renouvellement à partir du",
    paymentDueOn: "Paiement dû le",
  });
});

test("deadlineDateLabels maps each Échéances view to its exact date meaning", () => {
  assert.equal(deadlineDateLabels.today, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.upcoming, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.expired, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.overdue, "Paiement dû le");
});

test("paymentLabels name each payment state and never call a review or an exemption late", () => {
  assert.deepEqual(paymentLabels, {
    paid: "Payé",
    unpaid: "À payer",
    overdue: "En retard",
    exempt: "Exonéré",
    review: "À vérifier",
  });
  assert.doesNotMatch(paymentLabels.review, /retard/i);
  assert.doesNotMatch(paymentLabels.exempt, /dû|payer|retard/i);
});
