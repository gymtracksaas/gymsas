import test from "node:test";
import assert from "node:assert/strict";

import {
  deadlineRowDateLabel,
  dueDayLabel,
  dueDayTone,
  paymentLabels,
} from "./contracts.ts";

test("each Échéances row says the exact meaning of its date", () => {
  assert.equal(deadlineRowDateLabel("renewal", { ended: false }), "Valable jusqu’au");
  assert.equal(deadlineRowDateLabel("renewal", { ended: true }), "Expiré le");
  assert.equal(deadlineRowDateLabel("unpaid", { ended: true }), "Paiement dû le");
});

test("a payment due today is not late and yesterday is one day late", () => {
  for (const [days, label, tone] of [
    [0, "À payer aujourd’hui", "caution"], [1, "1 jour de retard", "critical"], [31, "31 jours de retard", "critical"],
    [-1, "À payer dans 1 jour", "neutral"], [-9, "À payer dans 9 jours", "neutral"],
  ]) assert.deepEqual([dueDayLabel(days), dueDayTone(days)], [label, tone]);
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
