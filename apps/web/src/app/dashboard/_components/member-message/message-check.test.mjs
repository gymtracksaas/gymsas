import assert from "node:assert/strict";
import test from "node:test";

import { parseMessageCheckAnswer, parseMessageCheckOutcome, parseMessageCheckRequest } from "./check.ts";
import { answeredState, HIDDEN_CHANGE_MESSAGE, messageCheckBody, stoppedMessage } from "./message-state.ts";
import { reminderFacts } from "../../deadlines/reminder.ts";
import { detailValues, fillText, messageText, reminderMessageKey } from "./message-templates.ts";
import { defaultTexts } from "./texts.ts";

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const PHONE = "+212612345678";
const reminder = { purpose: "reminder", phone: PHONE, periodId: id(3), dateKind: "payment-due", date: "2026-12-02", ended: false, amountMinor: "20000" };
const receipt = { purpose: "receipt", phone: null, paymentId: id(4), startDate: "2026-12-01", endDate: "2026-12-31" };
const reminderDetails = { purpose: "reminder", status: "current", ended: false, endDate: "2026-12-31", dueDate: "2026-12-05", amountMinor: "15000" };
const receiptDetails = { purpose: "receipt", status: "cancelled", startDate: "2026-12-01", endDate: "2026-12-31" };
const closureCheck = { purpose: "closure", phone: PHONE, endDate: "2027-04-05" };
const closureDetails = { purpose: "closure", endDate: "2027-04-05" };
const closureState = () => ({ phone: PHONE, facts: { purpose: "closure", endDate: "2027-04-05" }, lock: null });
const state = () => ({ phone: PHONE, facts: reminderFacts({ periodId: id(3), date: "2026-12-02", amountMinor: "20000" }, "overdue"), lock: null });
const receiptState = () => ({ phone: PHONE, facts: { purpose: "receipt", paymentId: id(4), status: "valid", startDate: "2026-12-01", endDate: "2026-12-31" }, lock: null });

test("a check request keeps only its exact fields", () => {
  for (const check of [reminder, receipt, closureCheck, { ...reminder, phone: null, periodId: null, dateKind: "membership-end", amountMinor: null }]) {
    const request = { organizationId: id(1), membershipId: id(2), check };
    assert.deepEqual(parseMessageCheckRequest(request), request);
  }
  for (const check of [
    { ...reminder, message: "Bonjour" }, { ...reminder, dateKind: "today" }, { ...reminder, date: "02/12/2026" }, { ...reminder, amountMinor: "200.00" },
    { ...reminder, phone: 6 }, { ...reminder, ended: "no" }, { ...receipt, paymentId: "x" }, { purpose: "receipt" }, { ...receipt, purpose: "other" },
    { ...closureCheck, endDate: "05/04/2027" }, { ...closureCheck, startDate: "2027-04-01" }, null,
  ]) assert.equal(parseMessageCheckRequest({ organizationId: id(1), membershipId: id(2), check }), null, JSON.stringify(check));
  assert.equal(parseMessageCheckRequest({ organizationId: "../x", membershipId: id(2), check: receipt }), null);
  assert.equal(parseMessageCheckRequest(null), null);
});

test("an answer is accepted only in the agreed shape and for the same kind of message", () => {
  for (const answer of [
    { result: "ready", phone: PHONE }, { result: "phone-changed", phone: null },
    { result: "details-changed", phone: PHONE, details: reminderDetails }, { result: "details-hidden" },
  ]) assert.deepEqual(parseMessageCheckAnswer(answer, "reminder"), answer);
  for (const answer of [
    null, {}, { result: "sent" }, { result: "ready", phone: null }, { result: "ready" }, { result: "details-hidden", phone: PHONE },
    { result: "details-changed", phone: PHONE, details: receiptDetails },
    { result: "details-changed", phone: PHONE, details: { ...reminderDetails, status: "late" } },
    { result: "details-changed", phone: PHONE, details: { ...reminderDetails, ended: "no" } },
    { result: "details-changed", phone: PHONE, details: { ...reminderDetails, amountMinor: 15000 } },
  ]) assert.throws(() => parseMessageCheckAnswer(answer, "reminder"), JSON.stringify(answer));
  for (const answer of [{ result: "ready", phone: PHONE }, { result: "details-changed", phone: PHONE, details: closureDetails }, { result: "details-hidden" }]) {
    assert.deepEqual(parseMessageCheckAnswer(answer, "closure"), answer);
  }
  assert.throws(() => parseMessageCheckAnswer({ result: "details-changed", phone: PHONE, details: receiptDetails }, "closure"));
  assert.throws(() => parseMessageCheckAnswer({ result: "details-changed", phone: PHONE, details: { ...closureDetails, status: "valid" } }, "closure"));
  assert.deepEqual(parseMessageCheckOutcome({ result: "denied", reason: "access" }, "receipt"), { result: "denied", reason: "access" });
  assert.throws(() => parseMessageCheckOutcome({ result: "denied", reason: "other" }, "receipt"));
});

test("the next click submits the new phone and the new details", () => {
  assert.deepEqual(messageCheckBody(state()), reminder);
  const phone = answeredState(state(), { result: "phone-changed", phone: "+212600000009" });
  assert.equal(messageCheckBody(phone.state).phone, "+212600000009");
  assert.match(phone.notice, /numéro a changé/);
  assert.match(answeredState(state(), { result: "phone-changed", phone: null }).notice, /supprimé/);

  const changed = answeredState(state(), { result: "details-changed", phone: PHONE, details: reminderDetails });
  assert.deepEqual(messageCheckBody(changed.state), { ...reminder, date: "2026-12-05", amountMinor: "15000" });
  assert.equal(stoppedMessage(changed.state), null);
  const moved = answeredState(receiptState(), { result: "details-changed", phone: PHONE, details: { ...receiptDetails, status: "valid", endDate: "2027-01-05" } });
  assert.equal(messageCheckBody(moved.state).endDate, "2027-01-05");

  assert.deepEqual(messageCheckBody(closureState()), closureCheck);
  assert.equal(stoppedMessage(closureState()), null);
  const shifted = answeredState(closureState(), { result: "details-changed", phone: PHONE, details: { ...closureDetails, endDate: "2027-04-10" } });
  assert.deepEqual(messageCheckBody(shifted.state), { ...closureCheck, endDate: "2027-04-10" });
  assert.match(shifted.notice, /ont changé/);
  const closureText = fillText(messageText([], "closure", "fr").body, detailValues({
    amountMinor: null, endDate: shifted.state.facts.endDate, firstName: "Amina", gym: "Atlas Gym", memberCode: "124",
  }));
  assert.match(closureText.text, /prolongé jusqu’au 10\/04\/2027/);
});

test("a membership that ended since the page loaded gets the ended text and can then be sent", () => {
  const shown = { phone: PHONE, facts: reminderFacts({ periodId: null, date: "2026-12-26", amountMinor: null }, "expiring"), lock: null };
  assert.equal(messageCheckBody(shown).ended, false);
  const { state: next, notice } = answeredState(shown, {
    result: "details-changed", phone: PHONE,
    details: { ...reminderDetails, ended: true, endDate: "2026-12-26", dueDate: null, amountMinor: null },
  });
  assert.match(notice, /ont changé/);
  assert.equal(stoppedMessage(next), null);
  assert.deepEqual(messageCheckBody(next), { ...messageCheckBody(shown), ended: true });
  const values = detailValues({ firstName: "Amina", gym: "Atlas Gym", memberCode: "124", ...next.facts });
  assert.match(fillText(messageText([], reminderMessageKey(next.facts), "fr").body, values).text, /a pris fin le 26\/12\/2026/);
});

test("a settled, renewed or cancelled state explains why nothing can be sent", () => {
  for (const [status, words] of [["settled", /réglé/], ["renewed", /renouvelé/], ["cancelled", /annulé/]]) {
    const { state: next } = answeredState(state(), { result: "details-changed", phone: PHONE, details: { ...reminderDetails, status, amountMinor: null } });
    assert.match(stoppedMessage(next), words);
  }
  assert.match(stoppedMessage(answeredState(receiptState(), { result: "details-changed", phone: PHONE, details: receiptDetails }).state), /annulé/);
  assert.equal(stoppedMessage(answeredState(receiptState(), { result: "details-hidden" }).state), HIDDEN_CHANGE_MESSAGE);
});

test("every language has a closure text with its details", () => {
  for (const language of ["fr", "darija", "en"]) {
    const filled = fillText(defaultTexts[language].closure, detailValues({
      amountMinor: null, endDate: "2027-04-05", firstName: "Amina", gym: "Atlas Gym", memberCode: "124",
    }));
    assert.deepEqual(filled.missing, []);
    assert.match(filled.text, /05\/04\/2027/);
    assert.match(filled.text, /Amina/);
    assert.match(filled.text, /Atlas Gym/);
  }
});

test("a lost right removes the phone, and a lost connection keeps everything", () => {
  const denied = answeredState(state(), { result: "denied", reason: "access" });
  assert.deepEqual([denied.state.phone, denied.state.lock], [null, "denied"]);
  assert.match(answeredState(state(), { result: "denied", reason: "session" }).notice, /Reconnectez-vous/);
  assert.deepEqual(answeredState(state(), { result: "unavailable" }).state, state());
});
