import { formatMad } from "../../../lib/format.ts";
import test from "node:test";
import assert from "node:assert/strict";

import {
  membershipWindow,
  parseReceiptSummary,
  receiptAmountLine,
  receiptText,
  siteToday,
  whatsappDigits,
  whatsappHref,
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
  assert.equal(receiptAmountLine(free, "fr"), "0,00 MAD (Formule gratuite)");
  assert.equal(receiptAmountLine(free, "en"), "0.00 MAD (Free plan)");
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
  const message = receiptText(receipt, "fr");
  assert.equal(
    whatsappHref("06 12 34 56 78", message),
    "https://wa.me/212612345678?text=" + encodeURIComponent(message),
  );
  assert.equal(whatsappHref("unknown", message), "");
});

test("minor units render as exact MAD amounts", () => {
  assert.equal(formatMad("30000"), "300,00 MAD");
  assert.equal(formatMad("0"), "0,00 MAD");
  assert.equal(formatMad("50"), "0,50 MAD");
  assert.equal(formatMad("30000", "."), "300.00 MAD");
  assert.equal(formatMad("12x"), "");
});

test("membership windows match the server calendar for 1, 3 and 12 months", () => {
  assert.deepEqual(membershipWindow("2026-11-01", 1), { endDate: "2026-11-30", nextPaymentDate: "2026-11-30" });
  assert.deepEqual(membershipWindow("2026-11-01", 3), { endDate: "2027-01-31", nextPaymentDate: "2027-01-31" });
  assert.deepEqual(membershipWindow("2026-02-28", 12), { endDate: "2027-02-27", nextPaymentDate: "2027-02-27" });
  assert.deepEqual(membershipWindow("2024-01-31", 1), { endDate: "2024-02-28", nextPaymentDate: "2024-02-28" });
  assert.deepEqual(membershipWindow("2023-01-31", 1), { endDate: "2023-02-27", nextPaymentDate: "2023-02-27" });
  assert.deepEqual(membershipWindow("2026-12-31", 1), { endDate: "2027-01-30", nextPaymentDate: "2027-01-30" });
  assert.deepEqual(membershipWindow("bad", 1), { endDate: "", nextPaymentDate: "" });
  assert.deepEqual(membershipWindow("2026-11-01", 0), { endDate: "", nextPaymentDate: "" });
});

test("site-local today follows the site timezone, not the browser clock", () => {
  assert.match(siteToday("Africa/Casablanca"), /^\d{4}-\d{2}-\d{2}$/);
  const fixed = new Date("2026-11-01T00:30:00.000Z");
  assert.equal(siteToday("UTC", fixed), "2026-11-01");
  assert.equal(siteToday("Asia/Tokyo", fixed), "2026-11-01");
  assert.equal(siteToday("America/New_York", fixed), "2026-10-31");
  assert.equal(siteToday("Mars/Olympus", fixed), "");
});

test("the receipt text names the member, plan, dates and amount for each locale", () => {
  const fr = receiptText(receipt, "fr");
  assert.match(fr, /Reçu d’encaissement — Downtown/);
  assert.match(fr, /Membre : Amina Idrissi \(GT-000123\)/);
  assert.match(fr, /Formule : Mensuel · 1 mois/);
  assert.match(fr, /Période : 01\/11\/2026 – 30\/11\/2026/);
  assert.match(fr, /Montant : 300,00 MAD/);

  const en = receiptText(receipt, "en");
  assert.match(en, /Member : Amina Idrissi/);
  assert.match(en, /Amount : 300\.00 MAD/);
});

test("free-plan receipt text omits cash-received wording in both English and French", () => {
  const free = parseReceiptSummary({ ...receipt, paymentId: null, exempt: true, amountMinor: "0" });
  const en = receiptText(free, "en", "Africa/Casablanca");
  assert.match(en, /Free plan receipt — Downtown/);
  assert.match(en, /0\.00 MAD \(Free plan\)/);
  assert.match(en, /Exempt · Free plan · Recorded on/);
  assert.doesNotMatch(en, /\bCash\b|Collected on/i, "free-plan English receipt never claims cash was collected");

  const fr = receiptText(free, "fr", "Africa/Casablanca");
  assert.match(fr, /Reçu d’inscription — Downtown/);
  assert.match(fr, /0,00 MAD \(Formule gratuite\)/);
  assert.match(fr, /Exonéré · Formule gratuite · Enregistré le/);
  assert.doesNotMatch(fr, /Espèces|Encaissé le|Reçu d’encaissement/i, "free-plan French receipt never claims cash was collected");
});
