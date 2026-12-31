import assert from "node:assert/strict";
import test from "node:test";

import { formatMad } from "../../../lib/format.ts";
import { parseCheckoutRead } from "./checkout-response.ts";
import { collectionReceipt, grantedReceiptMembership } from "./collection-receipt.ts";
import { receiptText } from "./receipt.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const read = (relations = {}) => ({
  id: id(1), organizationId: id(2), memberId: id(3), planId: id(4), siteId: id(5), startDate: "2026-01-15", endDate: "2026-12-14",
  relations: {
    member: { access: "granted", id: id(3), organizationId: id(2), siteId: id(5), firstName: "Hamza", lastName: "Alami" },
    plan: { access: "granted", id: id(4), organizationId: id(2), name: "Mensuel", price: "250.00", currency: "MAD", durationMonths: 1 },
    ...relations,
  },
});
const expected = {
  membershipId: id(1), siteId: id(5), member: { id: id(3), fullName: "Hamza Alami", firstName: "Hamza", lastName: "Alami" },
  plan: { id: id(4), name: "Mensuel", durationMonths: 1 }, startDate: "2026-01-15", endDate: "2026-12-14",
};

test("the receipt read keeps only the receipt fields of the requested membership", () => {
  assert.deepEqual(grantedReceiptMembership(read(), id(1)), expected);
  assert.throws(() => grantedReceiptMembership(read(), id(9)));
  assert.throws(() => grantedReceiptMembership({ ...read(), startDate: null }, id(1)));
  assert.deepEqual(parseCheckoutRead({ ok: true, kind: "receipt", membership: expected }), { ok: true, kind: "receipt", membership: expected });
  assert.throws(() => parseCheckoutRead({ ok: true, kind: "receipt", membership: { ...expected, plan: { ...expected.plan, durationMonths: 0 } } }));
});

test("a member or a plan the role may not read gives no receipt", () => {
  for (const access of ["denied", "missing"]) {
    assert.equal(grantedReceiptMembership(read({ member: { access } }), id(1)), null);
    assert.equal(grantedReceiptMembership(read({ plan: { access } }), id(1)), null);
  }
});

test("a collected receipt names the paid period, not the whole membership", () => {
  const receipt = collectionReceipt({
    membership: expected,
    target: { phone: "+212612345678", memberCode: "142", memberNumber: "GT-000042", site: "Centre" },
    payment: { id: id(20), amount: "25000", receivedAt: "2026-02-15T10:00:00.000Z", receivedAtText: "15/02/2026 11:00" },
    period: { from: "2026-02-15", until: "2026-03-15" },
  });
  assert.equal(receipt.startDate, "2026-01-15");
  assert.equal(receipt.endDate, "2026-12-14");
  assert.deepEqual(receiptText(receipt, "Africa/Casablanca", "late-payment").split("\n"), [
    "Reçu d’encaissement — Centre",
    "Membre : Hamza Alami (142)",
    "Formule : Mensuel · 1 mois",
    "Période : 15/02/2026 – 14/03/2026",
    "Fin d'abonnement : 14/12/2026",
    `Montant : ${formatMad("25000")}`,
    `Reçu ${id(20)} · Encaissé le 15/02/2026 11:00`,
  ]);
});

test("a collected receipt shows the old number when the member has no code", () => {
  const receipt = collectionReceipt({
    membership: expected,
    target: { phone: null, memberCode: null, memberNumber: "GT-000042", site: "Centre" },
    payment: { id: id(20), amount: "25000", receivedAt: "2026-02-15T10:00:00.000Z" },
    period: { from: "2026-02-15", until: "2026-03-15" },
  });
  assert.match(receiptText(receipt), /Membre : Hamza Alami \(GT-000042\)/);
});

test("a receipt keeps the collecting site after the member moved", () => {
  const receipt = collectionReceipt({
    membership: expected,
    target: { phone: null, memberCode: "142", memberNumber: "GT-000042", site: "Rabat" },
    payment: { id: id(20), amount: "25000", receivedAt: "2026-02-15T10:00:00.000Z", site: { id: id(6), name: "Casa" } },
    period: { from: "2026-02-15", until: "2026-03-15" },
  });
  assert.deepEqual(receipt.site, { id: id(6), name: "Casa" });
  assert.match(receiptText(receipt), /^Reçu d’encaissement — Casa/);
});

test("a saved receipt keeps its own names and paid dates without changing the end of a longer membership", () => {
  const receiptSnapshot = {
    receiptNumber: "118", gymName: "Salle", siteName: "Casa", memberName: "Hamza Ancien", memberCode: "142", memberFirstName: "Hamza",
    memberLastName: "Ancien", collectorName: "Karim", planName: "Ancienne formule", periodStart: "2026-02-15", periodEnd: "2026-03-09",
    membershipFree: false, namesCopiedOn: null,
  };
  const saved = (membership) => collectionReceipt({
    membership,
    target: { phone: null, memberCode: "142", memberNumber: "GT-000042", site: "Centre" },
    payment: { id: id(20), amount: "25000", receivedAt: "2026-02-15T10:00:00.000Z", receiptSnapshot },
    period: { from: "2026-02-15", until: "2026-03-15" },
  });
  const long = saved(expected);
  assert.deepEqual([long.receiptNumber, long.member.fullName, long.plan.name, long.site.name], ["118", "Hamza Ancien", "Ancienne formule", "Casa"]);
  assert.deepEqual(long.paidPeriod, { startDate: "2026-02-15", endDate: "2026-03-09" });
  assert.deepEqual([long.startDate, long.endDate], ["2026-01-15", "2026-12-14"]);
  const single = saved({ ...expected, startDate: "2026-02-15", endDate: "2026-03-14" });
  assert.deepEqual([single.startDate, single.endDate], ["2026-02-15", "2026-03-09"]);
});
