import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { reminderFacts } from "../../deadlines/reminder.ts";
import { isLongMessage, LONG_LINK_LENGTH, whatsappDigits, whatsappHref } from "./link.ts";
import { receiptIntroduction, reminderMessage } from "./texts.ts";

const base = { name: " Amina Idrissi ", gym: "Atlas Gym", endDate: "2026-12-30", ended: false, amountMinor: null };
const AMOUNT = "200,00\u00a0MAD";

const expected = {
  fr: {
    ending: "Bonjour Amina Idrissi, votre abonnement chez Atlas Gym se termine le 30/12/2026. Pensez à le renouveler lors de votre prochain passage. Merci !",
    ended: "Bonjour Amina Idrissi, votre abonnement chez Atlas Gym a pris fin le 30/12/2026. Vous pouvez le renouveler lors de votre prochain passage. Merci !",
    payment: `Bonjour Amina Idrissi, il reste ${AMOUNT} à régler pour votre abonnement chez Atlas Gym. Vous pouvez payer lors de votre prochain passage. Merci !`,
    receipt: "Bonjour Amina Idrissi, voici votre reçu de Atlas Gym. Merci !",
  },
  darija: {
    ending: "Salam Amina Idrissi, l'abonnement dyalek f Atlas Gym ghadi ysali nhar 30/12/2026. T9der tjeddedo mlli tji l la salle. Chokran!",
    ended: "Salam Amina Idrissi, l'abonnement dyalek f Atlas Gym sala nhar 30/12/2026. T9der tjeddedo mlli tji l la salle. Chokran!",
    payment: `Salam Amina Idrissi, ba9i ${AMOUNT} f l'abonnement dyalek f Atlas Gym. T9der tkhelles mlli tji l la salle. Chokran!`,
    receipt: "Salam Amina Idrissi, hada reçu dyalek mn Atlas Gym. Chokran!",
  },
  en: {
    ending: "Hello Amina Idrissi, your membership at Atlas Gym ends on 30/12/2026. You can renew it on your next visit. Thank you!",
    ended: "Hello Amina Idrissi, your membership at Atlas Gym ended on 30/12/2026. You can renew it on your next visit. Thank you!",
    payment: `Hello Amina Idrissi, ${AMOUNT} is still due for your membership at Atlas Gym. You can pay on your next visit. Thank you!`,
    receipt: "Hello Amina Idrissi, here is your receipt from Atlas Gym. Thank you!",
  },
};

test("each language names the gym and follows the state of the membership", () => {
  for (const [language, texts] of Object.entries(expected)) {
    assert.equal(reminderMessage(language, base), texts.ending);
    assert.equal(reminderMessage(language, { ...base, ended: true }), texts.ended);
    assert.equal(reminderMessage(language, { ...base, amountMinor: "20000" }), texts.payment);
    assert.equal(reminderMessage(language, { ...base, ended: true, amountMinor: "20000" }), texts.payment);
    assert.equal(receiptIntroduction(language, base), texts.receipt);
  }
});

test("a member who owes nothing never receives a text about money, and no text names Gymtrack", () => {
  for (const language of Object.keys(expected)) {
    for (const amountMinor of [null, "0"]) {
      for (const ended of [true, false]) {
        assert.doesNotMatch(reminderMessage(language, { ...base, ended, amountMinor }), /MAD|régler|payer|tkhelles|ba9i|due|pay/);
      }
    }
    assert.doesNotMatch(Object.values(expected[language]).join(" "), /gymtrack/i);
  }
  assert.equal(reminderMessage("fr", { ...base, endDate: null }), "", "a renewal text needs the end date");
});

test("a late payment is checked by its due date and a membership by its end date", () => {
  const row = { periodId: null, date: "2026-12-02", amountMinor: "20000" };
  const late = reminderFacts(row, "overdue");
  assert.deepEqual([late.dateKind, late.dueDate, late.endDate], ["payment-due", "2026-12-02", null]);
  for (const kind of ["expiring", "expired"]) {
    const facts = reminderFacts(row, kind);
    assert.deepEqual([facts.dateKind, facts.endDate, facts.dueDate, facts.ended], ["membership-end", "2026-12-02", null, kind === "expired"]);
  }
});

test("the link gives back exactly the text with accents, line breaks, emoji and Arabic letters", () => {
  const text = `Été à l'hôtel & 100 % ?\n\nسلام يوسف 💪🏽\n${AMOUNT} + #1`;
  const link = new URL(whatsappHref("06 12 34 56 78", text));
  assert.equal(link.origin + link.pathname, "https://wa.me/212612345678");
  assert.equal(link.searchParams.get("text"), text);
  assert.equal(new URL(whatsappHref("+212612345678", "a\ud83db")).searchParams.get("text"), "a\ufffdb", "a broken character never stops the link");
});

test("no usable phone gives no number and no link", () => {
  for (const phone of [null, undefined, "", "unknown"]) assert.equal(whatsappDigits(phone), null);
  assert.equal(whatsappHref("unknown", "Bonjour"), "");
});

test("a message is long only when its encoded link passes the limit", () => {
  const phone = "+212612345678";
  const room = LONG_LINK_LENGTH - whatsappHref(phone, "").length;
  assert.equal(isLongMessage(phone, "a".repeat(room)), false);
  assert.equal(isLongMessage(phone, "a".repeat(room + 1)), true);
  assert.equal(isLongMessage(null, "é".repeat(1000)), true, "the warning also helps a person who copies");
});

test("one source file builds WhatsApp links", () => {
  const src = new URL("../../../../", import.meta.url);
  const files = readdirSync(src, { recursive: true })
    .map((file) => file.replaceAll("\\", "/"))
    .filter((file) => /\.tsx?$/.test(file) && /wa\.me|api\.whatsapp\.com|web\.whatsapp\.com|whatsapp:\/\//.test(readFileSync(new URL(file.split("/").map(encodeURIComponent).join("/"), src), "utf8")));
  assert.deepEqual(files, ["app/dashboard/_components/member-message/link.ts"]);
});
