import assert from "node:assert/strict";
import test from "node:test";

import { reminderFacts } from "../../deadlines/reminder.ts";
import { parseSentReminder } from "./last-reminder.ts";
import { reminderKind } from "./message-state.ts";
import { recentReminderWarning, reminderLine } from "./reminder-lines.ts";
import { createSentQuestion } from "./sent-question.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const CASABLANCA = "Africa/Casablanca";
const line = { id: id(1), kind: "overdue", language: "fr", subjectDate: "2026-12-01", sentAt: "2020-01-05T09:00:00Z", sentByName: "Hamza" };
const reminder = { kind: "overdue", language: "fr", periodId: id(3) };

function setup() {
  let keys = 0;
  const saves = [];
  const question = createSentQuestion(() => `key-${++keys}`);
  const save = (result) => (key, body) => {
    saves.push({ key, body });
    return result instanceof Error ? Promise.reject(result) : Promise.resolve(result);
  };
  return { question, saves, save };
}

test("the warning names the person, the moment at the site and the date concerned", () => {
  const warning = (now, changes = {}) => recentReminderWarning({ ...line, ...changes }, CASABLANCA, new Date(now));
  assert.equal(warning("2020-01-05T15:00:00Z"),
    "Rappel envoyé par Hamza aujourd’hui à 10:00 pour le paiement du 01/12/2026. Vous pouvez continuer.");
  assert.match(warning("2020-01-06T08:00:00Z"), /par Hamza hier à 10:00/);
  assert.match(warning("2020-01-09T08:00:00Z"), /par Hamza le 05\/01\/2020 à 10:00/);
  assert.match(warning("2020-01-05T15:00:00Z", { sentByName: null }), /par un collègue aujourd’hui/);
  for (const kind of ["expiring", "expired"]) {
    assert.match(warning("2020-01-05T15:00:00Z", { kind }), /pour la fin d’abonnement du 01\/12\/2026\./);
  }
  assert.match(recentReminderWarning(line, "Not/AZone", new Date("2020-01-05T15:00:00Z")), /aujourd’hui à 10:00/);
});

test("a profile line gives the kind, the date concerned, the language, the person and the moment", () => {
  assert.deepEqual(reminderLine(line, CASABLANCA), {
    id: id(1), title: "Paiement à régler", details: "Paiement du 01/12/2026 · Français", confirmation: "Envoi confirmé par Hamza le 05/01/2020 à 10:00",
  });
  const other = reminderLine({ ...line, kind: "expired", language: "darija", sentByName: null }, CASABLANCA);
  assert.deepEqual([other.title, other.details], ["Abonnement terminé", "Fin d’abonnement le 01/12/2026 · Darija"]);
  assert.match(other.confirmation, /par un collègue/);
});

test("the kind follows the current facts", () => {
  for (const kind of ["expiring", "expired", "overdue"]) {
    assert.equal(reminderKind(reminderFacts({ periodId: id(3), date: "2026-12-01", amountMinor: "20000" }, kind)), kind);
  }
});

test("only the exact agreed fields can be saved", () => {
  assert.deepEqual(parseSentReminder(reminder), reminder);
  assert.deepEqual(parseSentReminder({ ...reminder, kind: "expired", periodId: null }), { ...reminder, kind: "expired", periodId: null });
  for (const value of [null, { ...reminder, periodId: null }, { ...reminder, kind: "receipt" }, { ...reminder, language: "ar" }, { ...reminder, message: "Bonjour" }, { ...reminder, periodId: "x" }]) {
    assert.equal(parseSentReminder(value), null, JSON.stringify(value));
  }
});

test("nothing is saved before a question or after the answer no", async () => {
  const { question, saves, save } = setup();
  assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "ignored" });
  question.ask(reminder);
  question.dismiss();
  assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "ignored" });
  assert.deepEqual(saves, []);
});

test("opening WhatsApp again keeps one question, and an answered question gets a new key", async () => {
  const { question, saves, save } = setup();
  question.ask(reminder);
  question.ask({ ...reminder, language: "en" });
  assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "saved" });
  question.ask(reminder);
  await question.confirm(save({ ok: true }));
  assert.deepEqual(saves, [{ key: "key-1", body: { ...reminder, language: "en" } }, { key: "key-2", body: reminder }]);
});

test("a double click saves once", async () => {
  const { question, saves, save } = setup();
  question.ask(reminder);
  const first = question.confirm(save({ ok: true }));
  assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "ignored" });
  assert.deepEqual(await first, { kind: "saved" });
  assert.equal(saves.length, 1);
});

test("an uncertain answer keeps the question and sends the same key and body again", async () => {
  for (const lost of [{ ok: false, reason: "uncertain" }, new TypeError("fetch failed")]) {
    const { question, saves, save } = setup();
    question.ask(reminder);
    const answer = await question.confirm(save(lost));
    assert.deepEqual([answer.open, answer.uncertain, answer.notice], [true, true, "Nous n’avons pas pu confirmer l’enregistrement. Réessayez."]);
    question.ask({ ...reminder, language: "en" });
    assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "saved" });
    assert.deepEqual(saves[1], saves[0]);
  }
});

test("a lost right closes the question and says what is known about the earlier attempt", async () => {
  const { question, save } = setup();
  question.ask(reminder);
  const refused = await question.confirm(save({ ok: false, reason: "access" }));
  assert.deepEqual([refused.open, refused.notice], [false, "Vous n’avez plus accès à ce membre. Rien n’a été enregistré."]);
  assert.deepEqual(await question.confirm(save({ ok: true })), { kind: "ignored" });

  question.ask(reminder);
  await question.confirm(save({ ok: false, reason: "uncertain" }));
  const later = await question.confirm(save({ ok: false, reason: "session" }));
  assert.match(later.notice, /Reconnectez-vous\. Une tentative précédente a peut-être été enregistrée/);
  assert.doesNotMatch(later.notice, /Rien n’a été enregistré/);
});

test("a refused save can be tried again and never hides an earlier uncertain one", async () => {
  const { question, saves, save } = setup();
  question.ask(reminder);
  const failed = await question.confirm(save({ ok: false, reason: "failed" }));
  assert.deepEqual([failed.open, failed.uncertain], [true, false]);
  assert.match(failed.notice, /n’a pas pu être enregistré/);
  await question.confirm(save({ ok: false, reason: "uncertain" }));
  const again = await question.confirm(save({ ok: false, reason: "failed" }));
  assert.equal(again.uncertain, true);
  assert.match(again.notice, /pas pu confirmer/);
  assert.deepEqual(new Set(saves.map(({ key }) => key)), new Set(["key-1"]));
});
