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
  whatsappDigits,
  whatsappHref,
  withRecordedAtText,
} from "./receipt.ts";

const receipt = {
  paymentId: "00000000-0000-4000-8000-000000000001",
  exempt: false,
  member: {
    id: "00000000-0000-4000-8000-000000000002",
    firstName: "Amina",
    lastName: "Idrissi",
    phone: "0612345678",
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
  const served = withRecordedAtText(receipt, "fr", "Africa/Casablanca");
  assert.match(served.recordedAtText, /01\/11\/2026.*10:30:00/);
  assert.ok(receiptText(served, "fr", "Etc/GMT-1").endsWith(served.recordedAtText));
  assert.match(receiptText(receipt, "fr", "Etc/GMT-1"), /11:30:00$/);
  assert.equal(withRecordedAtText(receipt, "fr", undefined), receipt);
  assert.equal(withRecordedAtText(receipt, "fr", "Mars/Olympus"), receipt);
});

test("a malformed receipt summary is rejected instead of partially shown", () => {
  for (const bad of [
    null,
    [],
    { ...receipt, exempt: "yes" },
    { ...receipt, amountMinor: "-100" },
    { ...receipt, amountMinor: "300.00" },
    { ...receipt, currency: "EUR" },
    { ...receipt, paymentId: "not-a-uuid" },
    { ...receipt, recordedAt: "2026-11-01 10:30" },
    { ...receipt, member: { ...receipt.member, phone: 6 } },
    { ...receipt, member: { ...receipt.member, memberNumber: "123" } },
    { ...receipt, plan: { ...receipt.plan, durationMonths: 0 } },
    { ...receipt, startDate: "2026-11-1" },
    { ...receipt, site: { name: "Downtown" } },
  ]) {
    assert.throws(() => parseReceiptSummary(bad), JSON.stringify(bad)?.slice(0, 60));
  }
});

test("a free-plan receipt parses with a null payment id and zero amount", () => {
  const free = parseReceiptSummary({ ...receipt, paymentId: null, exempt: true, amountMinor: "0" });
  assert.equal(free.paymentId, null);
  assert.equal(free.exempt, true);
  assert.equal(receiptAmountLine(free, "fr"), "0,00\u00a0MAD (Formule gratuite)");
  assert.equal(receiptAmountLine(free, "en"), "0.00\u00a0MAD (Free plan)");
  const en = receiptText(free, "en", "Africa/Casablanca", "registration");
  assert.match(en, /Membership ends : 30\/11\/2026/);
  assert.match(en, /Renewal from : 01\/12\/2026/);
  assert.match(en, /Amount : 0\.00\u00a0MAD \(Free plan\)/);
  assert.doesNotMatch(en, /Next payment|Prochain paiement/i);
});

test("Moroccan local numbers normalize to wa.me digits", () => {
  for (const phone of ["0612345678", "+212612345678", "212612345678", "212 6 12 34 56 78"]) {
    assert.equal(whatsappDigits(phone), "212612345678", phone);
  }
  assert.equal(whatsappDigits("0712345678"), "212712345678");
  assert.equal(whatsappDigits("05 12-34.56 (78)"), "212512345678");
});

test("international numbers keep their country code and formatting noise is ignored", () => {
  assert.equal(whatsappDigits("+33 6 12 34 56 78"), "33612345678");
  assert.equal(whatsappDigits("00212612345678"), "212612345678");
  assert.equal(whatsappDigits("612345678"), "212612345678");
  assert.equal(whatsappDigits("+33123456789"), "33123456789");
});

test("missing or invalid numbers yield no WhatsApp link", () => {
  for (const phone of [null, undefined, "", "unknown", "06 12 34 56", "061234567890", "21261234567", "051234567", "+", "abc0612345678",
    "+21261234567", "+2126123456789", "2126123456789", "061234567", "51234567", "+21251234567890123"]) {
    assert.equal(whatsappDigits(phone), null, String(phone));
  }
});

test("the wa.me link carries the digits and the encoded receipt text", () => {
  const message = receiptText(receipt, "fr", "Africa/Casablanca", "renewal");
  assert.equal(
    whatsappHref("06 12 34 56 78", message),
    "https://wa.me/212612345678?text=" + encodeURIComponent(message),
  );
  assert.equal(whatsappHref("unknown", message), "");
});

test("minor units render as exact MAD amounts", () => {
  assert.equal(formatMad("30000"), "300,00\u00a0MAD");
  assert.equal(formatMad("0"), "0,00\u00a0MAD");
  assert.equal(formatMad("50"), "0,50\u00a0MAD");
  assert.equal(formatMad("30000", "en"), "300.00\u00a0MAD");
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

test("the receipt text names Membership ends and conditional Renewal from in both locales without Next payment", () => {
  const fr = receiptText(receipt, "fr", "Africa/Casablanca", "renewal");
  assert.match(fr, /Reçu d’encaissement — Downtown/);
  assert.match(fr, /Membre : Amina Idrissi \(GT-000123\)/);
  assert.match(fr, /Formule : Mensuel · 1 mois/);
  assert.match(fr, /Période : 01\/11\/2026 – 30\/11\/2026/);
  assert.match(fr, /Fin d'abonnement : 30\/11\/2026/);
  assert.match(fr, /Renouvellement à partir du : 01\/12\/2026/);
  assert.match(fr, /Montant : 300,00\u00a0MAD/);
  assert.doesNotMatch(fr, /Prochain paiement|Next payment/i);

  const en = receiptText(receipt, "en", "Africa/Casablanca", "registration");
  assert.match(en, /Member : Amina Idrissi/);
  assert.match(en, /Membership ends : 30\/11\/2026/);
  assert.match(en, /Renewal from : 01\/12\/2026/);
  assert.match(en, /Amount : 300\.00\u00a0MAD/);
  assert.doesNotMatch(en, /Next payment|Prochain paiement/i);

  const lateFr = receiptText(receipt, "fr", "Africa/Casablanca", "late-payment");
  assert.match(lateFr, /Fin d'abonnement : 30\/11\/2026/);
  assert.doesNotMatch(lateFr, /Renouvellement à partir du/);
  assert.doesNotMatch(lateFr, /Prochain paiement/i);

  const endedEarlier = receiptText(
    { ...receipt, startDate: "2026-09-01", endDate: "2026-09-30", recordedAt: "2026-11-01T10:30:00.000Z" },
    "en",
    "Africa/Casablanca",
    "registration",
  );
  assert.match(endedEarlier, /Membership ends : 30\/09\/2026/);
  assert.doesNotMatch(endedEarlier, /Renewal from/);
});

test("each receipt language writes thousands in one form on the card, in the copied text and in the WhatsApp link", () => {
  const large = parseReceiptSummary({ ...receipt, amountMinor: "125000" });
  for (const [locale, amount] of [["fr", "1\u00a0250,00\u00a0MAD"], ["en", "1,250.00\u00a0MAD"]]) {
    const text = receiptText(large, locale, "Africa/Casablanca");
    assert.equal(receiptAmountLine(large, locale), amount);
    assert.equal(text.split(" : ").filter((part) => part.startsWith(amount)).length, 1);
    assert.equal(new URL(whatsappHref("0612345678", text)).searchParams.get("text"), text);
  }
});

test("free-plan receipt text omits cash-received wording in both English and French", () => {
  const free = parseReceiptSummary({ ...receipt, paymentId: null, exempt: true, amountMinor: "0" });
  const en = receiptText(free, "en", "Africa/Casablanca");
  assert.match(en, /Free plan receipt — Downtown/);
  assert.match(en, /0\.00\u00a0MAD \(Free plan\)/);
  assert.match(en, /Exempt · Free plan · Recorded on/);
  assert.doesNotMatch(en, /\bCash\b|Collected on/i, "free-plan English receipt never claims cash was collected");

  const fr = receiptText(free, "fr", "Africa/Casablanca");
  assert.match(fr, /Reçu d’inscription — Downtown/);
  assert.match(fr, /0,00\u00a0MAD \(Formule gratuite\)/);
  assert.match(fr, /Exonéré · Formule gratuite · Enregistré le/);
  assert.doesNotMatch(fr, /Espèces|Encaissé le|Reçu d’encaissement/i, "free-plan French receipt never claims cash was collected");
});
