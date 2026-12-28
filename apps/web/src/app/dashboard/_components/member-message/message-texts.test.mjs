import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import test from "node:test";

import { reminderFacts } from "../../deadlines/reminder.ts";
import { isLongMessage, LONG_LINK_LENGTH, whatsappDigits, whatsappHref } from "./link.ts";
import {
  allowedDetails, checkedText, composedMessage, detailValues, fillText, messageKeys, messageText, missingNotice, reminderMessageKey, textLength,
} from "./message-templates.ts";
import { parseSavedTexts, parseSavedTextsOutcome } from "./saved-texts.ts";
import { messageLanguages } from "./texts.ts";

const base = { firstName: " Amina ", gym: "Atlas Gym", memberCode: "124", endDate: "2026-12-30", ended: false, amountMinor: null };
const filled = (language, message, facts = base, texts = []) => fillText(messageText(texts, message, language).body, detailValues(facts));
const reminderMessage = (language, facts) => filled(language, reminderMessageKey(facts), facts).text;
const receiptIntroduction = (language, facts) => filled(language, "receipt", facts).text;
const AMOUNT = "200,00\u00a0MAD";

const expected = {
  fr: {
    welcome: "Bienvenue chez Atlas Gym, Amina ! Votre code membre est 124. Bon entraînement !",
    ending: "Bonjour Amina, votre abonnement chez Atlas Gym se termine le 30/12/2026. Pensez à le renouveler lors de votre prochain passage. Merci !",
    ended: "Bonjour Amina, votre abonnement chez Atlas Gym a pris fin le 30/12/2026. Vous pouvez le renouveler lors de votre prochain passage. Merci !",
    payment: `Bonjour Amina, il reste ${AMOUNT} à régler pour votre abonnement chez Atlas Gym. Vous pouvez payer lors de votre prochain passage. Merci !`,
    receipt: "Bonjour Amina, voici votre reçu de Atlas Gym. Merci !",
  },
  darija: {
    welcome: "Mer7ba bik f Atlas Gym, Amina! Lcode dyalek houwa 124. Tadrib mowaffa9!",
    ending: "Salam Amina, l'abonnement dyalek f Atlas Gym ghadi ysali nhar 30/12/2026. T9der tjeddedo mlli tji l la salle. Chokran!",
    ended: "Salam Amina, l'abonnement dyalek f Atlas Gym sala nhar 30/12/2026. T9der tjeddedo mlli tji l la salle. Chokran!",
    payment: `Salam Amina, ba9i ${AMOUNT} f l'abonnement dyalek f Atlas Gym. T9der tkhelles mlli tji l la salle. Chokran!`,
    receipt: "Salam Amina, hada reçu dyalek mn Atlas Gym. Chokran!",
  },
  en: {
    welcome: "Welcome to Atlas Gym, Amina! Your member code is 124. Enjoy your training!",
    ending: "Hello Amina, your membership at Atlas Gym ends on 30/12/2026. You can renew it on your next visit. Thank you!",
    ended: "Hello Amina, your membership at Atlas Gym ended on 30/12/2026. You can renew it on your next visit. Thank you!",
    payment: `Hello Amina, ${AMOUNT} is still due for your membership at Atlas Gym. You can pay on your next visit. Thank you!`,
    receipt: "Hello Amina, here is your receipt from Atlas Gym. Thank you!",
  },
};

test("each language names the gym and follows the state of the membership", () => {
  for (const [language, texts] of Object.entries(expected)) {
    assert.equal(reminderMessage(language, base), texts.ending);
    assert.equal(reminderMessage(language, { ...base, ended: true }), texts.ended);
    assert.equal(reminderMessage(language, { ...base, amountMinor: "20000" }), texts.payment);
    assert.equal(reminderMessage(language, { ...base, ended: true, amountMinor: "20000" }), texts.payment);
    assert.equal(receiptIntroduction(language, base), texts.receipt);
    assert.equal(filled(language, "welcome").text, texts.welcome);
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

test("every default text respects the rules of a saved text", () => {
  for (const { key: language } of messageLanguages) {
    for (const message of messageKeys) {
      const text = messageText([], message, language);
      assert.deepEqual(checkedText(message, text), { ok: true, text }, `${message} ${language}`);
    }
  }
});

test("a text is refused with a clear reason when it is empty, too long or uses a wrong detail", () => {
  const problem = (message, body, closing = null) => {
    const checked = checkedText(message, { body, closing });
    return checked.ok ? null : [checked.field, checked.problem];
  };
  assert.deepEqual(problem("ending", " \r\n "), ["body", "Écrivez un texte."]);
  assert.match(problem("ending", "Bonjour {unknown}")[1], /\{unknown\} n’existe pas/);
  assert.match(problem("ending", "Bonjour {montant}")[1], /\{montant\} n’est pas disponible/);
  assert.match(problem("unpaid", "Bonjour {date}")[1], /\{date\} n’est pas disponible/);
  for (const text of ["a { b", "a } b", "{}", "{{prenom}}", "{a{code}}"]) assert.equal(problem("ending", text)?.[0], "body", text);
  for (const text of ["a\tb", "a\u0000b", "a\u0085b", "a\ud83d"]) assert.match(problem("ending", text)[1], /invisible/);
  assert.deepEqual(problem("receipt", "Bonjour", "{date}")?.[0], "closing");
  for (const message of messageKeys) {
    for (const detail of allowedDetails[message]) assert.equal(problem(message, `{${detail}}`), null, `${message} ${detail}`);
  }
});

test("the limit counts whole characters, also for emoji and Arabic letters", () => {
  for (const [message, limit] of [["ending", 600], ["receipt", 250]]) {
    for (const letter of ["a", "س", "💪"]) {
      assert.equal(checkedText(message, { body: letter.repeat(limit), closing: null }).ok, true, `${message} ${letter}`);
      const long = checkedText(message, { body: letter.repeat(limit + 1), closing: null });
      assert.equal(long.problem, `Ce texte est trop long : ${limit + 1} caractères, ${limit} au maximum.`);
    }
  }
  assert.equal(checkedText("receipt", { body: "a", closing: "b".repeat(251) }).field, "closing");
  assert.equal(textLength("  é\r\n💪 "), 3);
});

test("line breaks are kept, spaces around are removed and only a receipt has an ending", () => {
  assert.deepEqual(checkedText("receipt", { body: " a\r\nb\rc ", closing: " fin " }), { ok: true, text: { body: "a\nb\nc", closing: "fin" } });
  assert.deepEqual(checkedText("receipt", { body: "a", closing: "  " }), { ok: true, text: { body: "a", closing: null } });
  assert.deepEqual(checkedText("ending", { body: "a", closing: "b" }), { ok: true, text: { body: "a", closing: null } });
});

test("a saved text replaces only its message and language", () => {
  const texts = [{ message: "ending", language: "darija", body: "Salam {prenom} 💪", closing: null }];
  assert.equal(filled("darija", "ending", base, texts).text, "Salam Amina 💪");
  assert.equal(filled("fr", "ending", base, texts).text, expected.fr.ending);
  assert.equal(filled("darija", "comeback", base, texts).text, expected.darija.ended);
});

test("details are filled once, so a value never becomes a detail", () => {
  const facts = { ...base, gym: "Salle {code} $& {prenom}" };
  assert.equal(fillText("{salle} : {prenom} {prenom}", detailValues(facts)).text, "Salle {code} $& {prenom} : Amina Amina");
});

test("a missing value gives no text and names what is missing", () => {
  const { text, missing } = fillText("{prenom} {code} {code} {salle}", detailValues({ ...base, firstName: " ", memberCode: null }));
  assert.deepEqual([text, missing], ["", ["prenom", "code"]]);
  assert.equal(missingNotice(missing), "Il manque le prénom et le code du membre. Écrivez le message vous-même.");
  assert.equal(missingNotice([]), "");
  assert.deepEqual(fillText("Bonjour", detailValues({ ...base, firstName: null })), { text: "Bonjour", missing: [] });
});

test("a filled text reaches WhatsApp unchanged with accents, line breaks, emoji and Arabic letters", () => {
  const { text } = fillText("Été chez {salle} 💪🏽\n\nمرحبا {prenom}", detailValues({ ...base, firstName: "يوسف", gym: "L’Atlas & Fils" }));
  assert.equal(text, "Été chez L’Atlas & Fils 💪🏽\n\nمرحبا يوسف");
  assert.equal(new URL(whatsappHref("+212612345678", composedMessage(text, "Reçu", ""))).searchParams.get("text"), `${text}\n\nReçu`);
});

test("saved texts are accepted only in the agreed shape", () => {
  const item = { message: "receipt", language: "fr", body: "Bonjour", closing: "Merci" };
  assert.deepEqual(parseSavedTexts({ items: [item] }), [item]);
  assert.deepEqual(parseSavedTextsOutcome({ result: "ready", items: [] }), { result: "ready", items: [] });
  for (const wrong of [
    { ...item, message: "insurance" }, { ...item, language: "ar" }, { ...item, body: " " }, { ...item, body: null },
    { ...item, closing: "" }, { ...item, message: "ending" }, { ...item, extra: 1 },
  ]) assert.throws(() => parseSavedTexts({ items: [wrong] }), JSON.stringify(wrong));
  assert.throws(() => parseSavedTexts({ items: [item, item] }));
  assert.throws(() => parseSavedTexts([]));
});
