import { formatMad } from "../../../lib/format.ts";
import test from "node:test";
import assert from "node:assert/strict";

import {
  dayAfter,
  membershipWindow,
  parseReceiptSummary,
  receiptAmountLine,
  receiptRenewalFrom,
  receiptText,
  siteToday,
  withRecordedAtText,
} from "./receipt.ts";
import { whatsappHref } from "../_components/member-message/link.ts";

const receipt = {
  membershipId: "00000000-0000-4000-8000-000000000005",
  paymentId: "00000000-0000-4000-8000-000000000001",
  exempt: false,
  member: {
    id: "00000000-0000-4000-8000-000000000002",
    fullName: "Amina Idrissi",
    firstName: "Amina",
    lastName: "Idrissi",
    phone: "0612345678",
    memberCode: "124",
    memberNumber: "GT-000123",
  },
  site: { id: "00000000-0000-4000-8000-000000000003", name: "Downtown" },
  plan: { id: "00000000-0000-4000-8000-000000000004", name: "Mensuel", durationMonths: 1 },
  startDate: "2026-11-01",
  endDate: "2026-11-30",
  nextPaymentDate: "2026-11-30",
  amountMinor: "30000",
  currency: "MAD",
  recordedAt: "2026-11-01T10:30:00.000Z",
};

test("a well-formed receipt summary parses with its exact public fields", () => {
  const parsed = parseReceiptSummary(receipt);
  assert.deepEqual(parsed, receipt);
});

test("the copied receipt keeps the server-formatted time when the browser would compute another one", () => {
  const served = withRecordedAtText(receipt, "Africa/Casablanca");
  assert.match(served.recordedAtText, /01\/11\/2026.*10:30:00/);
  assert.ok(receiptText(served, "Etc/GMT-1").endsWith(served.recordedAtText));
  assert.match(receiptText(receipt, "Etc/GMT-1"), /11:30:00$/);
  assert.equal(withRecordedAtText(receipt, undefined), receipt);
  assert.equal(withRecordedAtText(receipt, "Mars/Olympus"), receipt);
});

test("a malformed receipt summary is rejected instead of partially shown", () => {
  for (const bad of [
    null,
    [],
    { ...receipt, exempt: "yes" },
    { ...receipt, membershipId: undefined },
    { ...receipt, membershipId: "membership" },
    { ...receipt, amountMinor: "-100" },
    { ...receipt, amountMinor: "300.00" },
    { ...receipt, currency: "EUR" },
    { ...receipt, paymentId: "not-a-uuid" },
    { ...receipt, recordedAt: "2026-11-01 10:30" },
    { ...receipt, member: { ...receipt.member, phone: 6 } },
    { ...receipt, member: { ...receipt.member, memberNumber: "123" } },
    { ...receipt, member: { ...receipt.member, memberCode: "099" } },
    { ...receipt, member: { ...receipt.member, memberCode: "GT-1" } },
    { ...receipt, member: { ...receipt.member, memberCode: 124 } },
    { ...receipt, member: { ...receipt.member, memberCode: "" } },
    { ...receipt, plan: { ...receipt.plan, durationMonths: 0 } },
    { ...receipt, startDate: "2026-11-1" },
    { ...receipt, site: { name: "Downtown" } },
  ]) {
    assert.throws(() => parseReceiptSummary(bad), JSON.stringify(bad)?.slice(0, 60));
  }
});

test("a receipt from an API without codes parses and shows the old number", () => {
  const { memberCode: _absent, ...member } = receipt.member;
  for (const previous of [member, { ...member, memberCode: null }]) {
    const parsed = parseReceiptSummary({ ...receipt, member: previous });
    assert.deepEqual(parsed, { ...receipt, member: { ...member, memberCode: null } });
    assert.match(receiptText(parsed), /Membre : Amina Idrissi \(GT-000123\)/);
  }
});

test("a free-plan receipt parses with a null payment id and zero amount", () => {
  const free = parseReceiptSummary({ ...receipt, paymentId: null, exempt: true, amountMinor: "0" });
  assert.equal(free.paymentId, null);
  assert.equal(free.exempt, true);
  assert.equal(receiptAmountLine(free), "0,00\u00a0MAD (Formule gratuite)");
  const text = receiptText(free, "Africa/Casablanca", "registration");
  assert.match(text, /Fin d'abonnement : 30\/11\/2026/);
  assert.match(text, /Renouvellement à partir du : 01\/12\/2026/);
  assert.match(text, /Montant : 0,00\u00a0MAD \(Formule gratuite\)/);
});

test("the wa.me link carries the digits and the encoded receipt text", () => {
  const message = receiptText(receipt, "Africa/Casablanca", "renewal");
  assert.match(message, /\(124\)/);
  assert.doesNotMatch(message, /GT-/);
  assert.equal(
    whatsappHref("06 12 34 56 78", message),
    "https://wa.me/212612345678?text=" + encodeURIComponent(message),
  );
});

test("minor units render as exact MAD amounts", () => {
  assert.equal(formatMad("30000"), "300,00\u00a0MAD");
  assert.equal(formatMad("0"), "0,00\u00a0MAD");
  assert.equal(formatMad("50"), "0,50\u00a0MAD");
  assert.equal(formatMad("12x"), "");
});

test("dayAfter handles month-end, leap year and year-end calendar rollovers", () => {
  assert.equal(dayAfter("2027-02-27"), "2027-02-28");
  assert.equal(dayAfter("2028-02-28"), "2028-02-29");
  assert.equal(dayAfter("2026-12-31"), "2027-01-01");
  assert.equal(dayAfter("bad"), "");
});

test("membership windows match the server calendar for 1, 3 and 12 months and expose renewalFrom", () => {
  assert.deepEqual(membershipWindow("2026-11-01", 1), { endDate: "2026-11-30", renewalFrom: "2026-12-01" });
  assert.deepEqual(membershipWindow("2026-11-01", 3), { endDate: "2027-01-31", renewalFrom: "2027-02-01" });
  assert.deepEqual(membershipWindow("2026-02-28", 12), { endDate: "2027-02-27", renewalFrom: "2027-02-28" });
  assert.deepEqual(membershipWindow("2027-01-31", 1), { endDate: "2027-02-27", renewalFrom: "2027-02-28" });
  assert.deepEqual(membershipWindow("2028-01-31", 1), { endDate: "2028-02-28", renewalFrom: "2028-02-29" });
  assert.deepEqual(membershipWindow("2024-01-31", 1), { endDate: "2024-02-28", renewalFrom: "2024-02-29" });
  assert.deepEqual(membershipWindow("2023-01-31", 1), { endDate: "2023-02-27", renewalFrom: "2023-02-28" });
  assert.deepEqual(membershipWindow("2026-12-31", 1), { endDate: "2027-01-30", renewalFrom: "2027-01-31" });
  assert.deepEqual(membershipWindow("bad", 1), { endDate: "", renewalFrom: "" });
  assert.deepEqual(membershipWindow("2026-11-01", 0), { endDate: "", renewalFrom: "" });
});

test("site-local today follows the site timezone, not the browser clock", () => {
  assert.match(siteToday("Africa/Casablanca"), /^\d{4}-\d{2}-\d{2}$/);
  const fixed = new Date("2026-11-01T00:30:00.000Z");
  assert.equal(siteToday("UTC", fixed), "2026-11-01");
  assert.equal(siteToday("Asia/Tokyo", fixed), "2026-11-01");
  assert.equal(siteToday("America/New_York", fixed), "2026-10-31");
  assert.equal(siteToday("Mars/Olympus", fixed), "");
});

test("receiptRenewalFrom follows site collection day and hides renewal on past-ended and late-payment receipts", () => {
  assert.equal(
    receiptRenewalFrom({ endDate: "2027-01-21", recordedAt: "2026-12-22T12:00:00.000Z" }, "registration", "Africa/Casablanca"),
    "2027-01-22",
  );
  assert.equal(
    receiptRenewalFrom({ endDate: "2026-12-21", recordedAt: "2026-12-22T12:00:00.000Z" }, "renewal", "Africa/Casablanca"),
    "2026-12-22",
  );
  assert.equal(
    receiptRenewalFrom({ endDate: "2026-12-20", recordedAt: "2026-12-22T12:00:00.000Z" }, "registration", "Africa/Casablanca"),
    undefined,
  );
  assert.equal(
    receiptRenewalFrom({ endDate: "2027-01-21", recordedAt: "2026-12-22T12:00:00.000Z" }, "late-payment", "Africa/Casablanca"),
    undefined,
  );
  assert.equal(
    receiptRenewalFrom({ endDate: "2026-10-30", recordedAt: "2026-11-01T00:30:00.000Z" }, "registration", "America/New_York"),
    "2026-10-31",
  );
  assert.equal(
    receiptRenewalFrom({ endDate: "2026-10-30", recordedAt: "2026-11-01T00:30:00.000Z" }, "registration", "UTC"),
    undefined,
  );
});

test("the receipt text names the end of the membership and a conditional renewal date, never a next payment", () => {
  const fr = receiptText(receipt, "Africa/Casablanca", "renewal");
  assert.match(fr, /Reçu d’encaissement — Downtown/);
  assert.match(fr, /Membre : Amina Idrissi \(124\)/);
  assert.match(fr, /Formule : Mensuel · 1 mois/);
  assert.match(fr, /Période : 01\/11\/2026 – 30\/11\/2026/);
  assert.match(fr, /Fin d'abonnement : 30\/11\/2026/);
  assert.match(fr, /Renouvellement à partir du : 01\/12\/2026/);
  assert.match(fr, /Montant : 300,00\u00a0MAD/);

  const registration = receiptText(receipt, "Africa/Casablanca", "registration");
  assert.match(registration, /Membre : Amina Idrissi/);
  assert.match(registration, /Fin d'abonnement : 30\/11\/2026/);
  assert.match(registration, /Renouvellement à partir du : 01\/12\/2026/);
  assert.match(registration, /Montant : 300,00\u00a0MAD/);

  const lateFr = receiptText(receipt, "Africa/Casablanca", "late-payment");
  assert.match(lateFr, /Fin d'abonnement : 30\/11\/2026/);
  assert.doesNotMatch(lateFr, /Renouvellement à partir du/);

  const endedEarlier = receiptText(
    { ...receipt, startDate: "2026-09-01", endDate: "2026-09-30", recordedAt: "2026-11-01T10:30:00.000Z" },
    "Africa/Casablanca",
    "registration",
  );
  assert.match(endedEarlier, /Fin d'abonnement : 30\/09\/2026/);
  assert.doesNotMatch(endedEarlier, /Renouvellement à partir du/);
});

test("a receipt writes thousands in one form on the card, in the copied text and in the WhatsApp link", () => {
  const large = parseReceiptSummary({ ...receipt, amountMinor: "125000" });
  const amount = "1\u00a0250,00\u00a0MAD";
  const text = receiptText(large, "Africa/Casablanca");
  assert.equal(receiptAmountLine(large), amount);
  assert.equal(text.split(" : ").filter((part) => part.startsWith(amount)).length, 1);
  assert.equal(new URL(whatsappHref("0612345678", text)).searchParams.get("text"), text);
});

test("free-plan receipt text omits cash-received wording", () => {
  const free = parseReceiptSummary({ ...receipt, paymentId: null, exempt: true, amountMinor: "0" });
  const fr = receiptText(free, "Africa/Casablanca");
  assert.match(fr, /Reçu d’inscription — Downtown/);
  assert.match(fr, /0,00\u00a0MAD \(Formule gratuite\)/);
  assert.match(fr, /Exonéré · Formule gratuite · Enregistré le/);
  assert.doesNotMatch(fr, /Espèces|Encaissé le|Reçu d’encaissement/i, "free-plan receipt never claims cash was collected");
});

test("the receipt lines sent to a member follow the chosen language and keep the same facts", () => {
  for (const [language, title, amount] of [["fr", "Reçu d’encaissement", "Montant : "], ["darija", "Reçu dyal lkhlass", "Lmeblegh: "], ["en", "Payment receipt", "Amount: "]]) {
    const lines = receiptText(receipt, "Africa/Casablanca", "renewal", { language }).split("\n");
    assert.equal(lines[0], `${title} — Downtown`);
    assert.ok(lines.includes(`${amount}300,00\u00a0MAD`));
    for (const fact of ["Amina Idrissi (124)", "Mensuel · 1 ", "01/11/2026 – 30/11/2026", receipt.paymentId]) {
      assert.ok(lines.some((line) => line.includes(fact)), `${language} ${fact}`);
    }
  }
  assert.equal(receiptText(receipt, "Africa/Casablanca", "renewal", { language: "fr" }), receiptText(receipt, "Africa/Casablanca", "renewal"));
});

test("a cancelled receipt says so and proposes no renewal date", () => {
  const text = receiptText(receipt, "Africa/Casablanca", "renewal", { cancelled: true });
  assert.match(text, /^Paiement annulé$/m);
  assert.doesNotMatch(text, /Renouvellement/);
});

test("AC8: a changed price shows both prices and the difference, in the three languages", () => {
  const changed = parseReceiptSummary({ ...receipt, amountMinor: "35000", priceChange: { originalMinor: "30000", finalMinor: "35000", reason: "Vestiaire" } });
  assert.deepEqual(changed.priceChange, { originalMinor: "30000", finalMinor: "35000" });
  const lines = receiptText(changed).split("\n");
  const amount = lines.indexOf(`Montant : ${formatMad("35000")}`);
  assert.deepEqual(lines.slice(amount - 2, amount), [`Prix normal : ${formatMad("30000")}`, `Supplément : ${formatMad("5000")}`]);
  assert.doesNotMatch(lines.join(), /Vestiaire/, "the reason never reaches the member");
  const lowered = { ...receipt, amountMinor: "25000", priceChange: { originalMinor: "30000", finalMinor: "25000" } };
  for (const [language, normal, reduction] of [["fr", "Prix normal : ", "Réduction : "], ["darija", "Taman l3adi: ", "Tkhfid: "], ["en", "Normal price: ", "Discount: "]]) {
    const text = receiptText(lowered, undefined, undefined, { language });
    assert.ok(text.includes(normal + formatMad("30000")) && text.includes(reduction + formatMad("5000")), language);
  }
  assert.throws(() => parseReceiptSummary({ ...receipt, priceChange: { originalMinor: "30000", finalMinor: "25000" } }), /Invalid changed price/);
});

test("a receipt with an offer shows its name and the reduction, in the three languages", () => {
  const parsed = parseReceiptSummary({ ...receipt, amountMinor: "25000", offer: { name: "Rentrée", originalMinor: "30000" } });
  assert.deepEqual(parsed.priceChange, { originalMinor: "30000", finalMinor: "25000", offerName: "Rentrée" });
  assert.deepEqual(parseReceiptSummary(parsed).priceChange, parsed.priceChange, "a kept receipt reads the same");
  for (const [language, normal, reduction] of [["fr", "Prix normal : ", "Réduction (Rentrée) : "], ["darija", "Taman l3adi: ", "Tkhfid (Rentrée): "], ["en", "Normal price: ", "Discount (Rentrée): "]]) {
    const text = receiptText(parsed, undefined, undefined, { language });
    assert.ok(text.includes(normal + formatMad("30000")) && text.includes(reduction + formatMad("5000")), language);
  }
  assert.throws(() => parseReceiptSummary({ ...receipt, offer: { name: " ", originalMinor: "35000" } }));
});

test("insurance receipts show exact separate cash and never imply a deferred membership is paid", () => {
  const insurance = { priceMinor: "10000", kind: "yearly", startsOn: "2026-11-01", endsOn: "2027-10-31", membershipPaid: false };
  const standalone = parseReceiptSummary({ ...receipt, amountMinor: "10000", insurance });
  assert.match(receiptText(standalone), /Assurance.*100/);
  assert.match(receiptText(standalone), /Non encaissé dans ce reçu/);
  assert.equal(receiptRenewalFrom(standalone, "registration"), undefined);
  assert.throws(() => parseReceiptSummary({ ...receipt, amountMinor: "30000", insurance }));
  const mixed = parseReceiptSummary({ ...receipt, amountMinor: "40000", insurance: { ...insurance, membershipPaid: true } });
  assert.match(receiptText(mixed), /Abonnement.*300/);
  assert.equal(mixed.amountMinor, "40000");
});

test("a historical numbered receipt labels copied names and shares the short reference, not the UUID", () => {
  const original = parseReceiptSummary({ ...receipt, receiptNumber:"100", collectorName:"Karim", gymName:"Salle ancienne", namesCopiedOn:"2026-12-30" });
  const text = receiptText(original, "Africa/Casablanca");
  assert.match(text,/Reçu 100/);
  assert.match(text,/Noms repris le.*30\/12\/2026/);
  assert.match(text,/Karim/);
  assert.doesNotMatch(text,new RegExp(receipt.paymentId));
  assert.throws(()=>parseReceiptSummary({...receipt,receiptNumber:"10"}));
});
