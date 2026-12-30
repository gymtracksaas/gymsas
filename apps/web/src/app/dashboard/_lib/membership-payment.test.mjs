import test from "node:test";
import assert from "node:assert/strict";

import {
  allowedPaymentChoices,
  freePlanPaymentChoice,
  membershipDateText,
  membershipDebtNotice,
  membershipPaymentText,
  parseMembershipSummary,
  paymentSubmitLabel,
  priceFromMinor,
} from "./membership-payment.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const summary = (changes = {}) => ({
  membershipId: id(1), membershipStatus: "active", membershipStartDate: "2026-12-01", membershipEndDate: "2026-12-31", membershipEnded: false,
  payment: "paid", dueMembershipId: null, duePeriodId: null, dueAmountMinor: null, ...changes,
});
const debt = { payment: "unpaid", dueMembershipId: id(1), duePeriodId: id(2), dueAmountMinor: "20000" };
const plain = (text) => text.replace(/\s/g, " ");

test("each situation has one payment word and one date text", () => {
  const words = (changes) => {
    const value = parseMembershipSummary(summary(changes));
    return [plain(membershipPaymentText(value)), membershipDateText(value)];
  };
  assert.deepEqual(words({}), ["Payé", "Valable jusqu’au 31/12/2026"]);
  assert.deepEqual(words({ membershipEnded: true }), ["Payé", "Expiré le 31/12/2026"]);
  assert.deepEqual(words(debt), ["Non payé · 200,00 MAD", "Valable jusqu’au 31/12/2026"]);
  assert.deepEqual(words({ ...debt, membershipEnded: true }), ["Non payé · 200,00 MAD", "Expiré le 31/12/2026"]);
  assert.deepEqual(words({ payment: "free" }), ["Gratuit", "Valable jusqu’au 31/12/2026"]);
  assert.deepEqual(words({ payment: "unrecorded" }), ["Règlement non enregistré", "Du 01/12/2026 au 31/12/2026"]);
  const cancelled = { membershipId: null, membershipStatus: null, membershipStartDate: null, membershipEndDate: null, membershipEnded: null };
  assert.deepEqual(words({ ...cancelled, ...debt }), ["Non payé · 200,00 MAD", "Sans abonnement"]);
});

test("imported coverage keeps its origin and never reads like a sale date", () => {
  const imported = parseMembershipSummary(summary({ imported: true, payment: "unrecorded" }));
  assert.equal(imported.imported, true);
  assert.equal(parseMembershipSummary(summary()).imported, false);
  assert.equal(parseMembershipSummary(summary({ imported: "yes" })).imported, false);
  assert.deepEqual([plain(membershipPaymentText(imported)), membershipDateText(imported)],
    ["Repris de votre ancien fichier", "Valable jusqu’au 31/12/2026"]);
  const ended = parseMembershipSummary(summary({ imported: true, payment: "unrecorded", membershipEnded: true }));
  assert.equal(membershipDateText(ended), "Expiré le 31/12/2026");
  assert.doesNotMatch(membershipDateText(imported), /Du .* au /);
  assert.equal(membershipPaymentText(parseMembershipSummary(summary({ imported: true, payment: "paid" }))), "Payé");
});

test("a summary that contradicts itself is refused", () => {
  for (const changes of [
    { payment: "late" }, { payment: "unpaid" }, { dueAmountMinor: "20000" }, { ...debt, dueAmountMinor: 20000 }, { ...debt, duePeriodId: null },
    { membershipId: null }, { membershipEndDate: null }, { membershipEndDate: "2026-11-30" }, { membershipStatus: "cancelled" }, { membershipEnded: null },
  ]) assert.throws(() => parseMembershipSummary(summary(changes)), undefined, JSON.stringify(changes));
  assert.throws(() => parseMembershipSummary(null));
});

test("the debt is announced only when there is one", () => {
  assert.equal(plain(membershipDebtNotice(parseMembershipSummary(summary(debt)))), "Ce membre doit déjà 200,00 MAD");
  for (const value of [null, undefined, parseMembershipSummary(summary())]) assert.equal(membershipDebtNotice(value), null);
});

test("the choices follow the right to collect and the button repeats the choice and the price", () => {
  assert.deepEqual(allowedPaymentChoices(true), ["cash", "later"]);
  assert.deepEqual(allowedPaymentChoices(false), ["later"]);
  assert.deepEqual([freePlanPaymentChoice(true), freePlanPaymentChoice(false)], ["cash", "later"]);
  assert.deepEqual([["cash", false], ["later", false], ["later", true]].map(([choice, free]) => plain(paymentSubmitLabel(choice, "200.00", free))),
    ["Encaisser · 200,00 MAD", "Enregistrer non payé · 200,00 MAD", "Confirmer la formule gratuite"]);
  assert.deepEqual(["20000", "5", "0", "12345"].map(priceFromMinor), ["200.00", "0.05", "0.00", "123.45"]);
});
