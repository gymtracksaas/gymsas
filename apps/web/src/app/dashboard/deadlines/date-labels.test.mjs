import test from "node:test";
import assert from "node:assert/strict";

import {
  dashboardPaymentLabels,
  dateMeaningLabels,
  deadlineDateLabels,
  paymentLabels,
} from "./contracts.ts";

test("dateMeaningLabels defines the canonical EN and FR vocabulary", () => {
  assert.deepEqual(dateMeaningLabels, {
    en: {
      membershipEnds: "Membership ends",
      renewalFrom: "Renewal from",
      paymentDueOn: "Payment due on",
    },
    fr: {
      membershipEnds: "Fin d'abonnement",
      renewalFrom: "Renouvellement à partir du",
      paymentDueOn: "Paiement dû le",
    },
  });
});

test("deadlineDateLabels maps each Échéances view to its exact date meaning", () => {
  assert.equal(deadlineDateLabels.today, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.upcoming, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.expired, "Fin d'abonnement");
  assert.equal(deadlineDateLabels.overdue, "Paiement dû le");
});

test("dashboardPaymentLabels uses English payment wording and hides overdue for review", () => {
  assert.deepEqual(dashboardPaymentLabels, {
    paid: "Payment complete",
    unpaid: "Payment due",
    overdue: "Payment overdue",
    exempt: "No payment required",
    review: "Payment to check",
  });
  assert.doesNotMatch(dashboardPaymentLabels.review, /overdue/i);
  assert.doesNotMatch(dashboardPaymentLabels.exempt, /due|overdue|owed/i);
  assert.deepEqual(Object.keys(dashboardPaymentLabels).sort(), Object.keys(paymentLabels).sort());
});
