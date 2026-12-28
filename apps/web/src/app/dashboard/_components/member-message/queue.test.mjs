import assert from "node:assert/strict";
import test from "node:test";

import {
  addNumber, changeDraft, confirmMember, hasUnansweredText, passOver, queueSummary, receiveState, rememberPhone, shownMember, showMember, showStep,
  startQueue, stateMessage, stopMember,
} from "./queue.ts";

const PHONE = "+212612345678";
const id = (n) => `membership-${n}`;
const person = (n, overrides) => ({ membershipId: id(n), memberId: `member-${n}`, siteId: "site-1", periodId: null, name: `Member ${n}`, phone: PHONE, amountMinor: null, ...overrides });
const people = (count) => Array.from({ length: count }, (_, index) => person(index + 1));
const current = (n, overrides) => ({ result: "current", item: { siteId: "site-1", periodId: null, name: `Member ${n}`, phone: PHONE, date: "2026-12-30", amountMinor: null, ...overrides } });
const skipped = (reason) => ({ result: "skipped", reason });
const start = (list) => {
  let keys = 0;
  return startQueue(list, () => `key-${++keys}`);
};
const next = (queue) => showStep(queue, queue.position + 1);
const previous = (queue) => showStep(queue, queue.position - 1);
const write = (queue, n, text) => changeDraft(queue, id(n), (draft) => ({ ...draft, text }));
const passedReasons = (queue) => queueSummary(queue).passed.map(({ member, reason }) => [member.name, reason]);

test("sixty people are each shown once when two pay and one renews during the work", () => {
  const changes = new Map([[id(3), skipped("paid")], [id(20), skipped("paid")], [id(40), skipped("renewed")]]);
  let queue = start(people(60));
  const shown = [];
  for (let member = shownMember(queue); member; member = shownMember(queue)) {
    const { membershipId } = member.start;
    shown.push(membershipId);
    const change = changes.get(membershipId);
    queue = receiveState(queue, membershipId, change ?? current(shown.length));
    if (!change) queue = confirmMember(queue, membershipId);
    queue = next(queue);
  }
  assert.deepEqual(shown, people(60).map(({ membershipId }) => membershipId));
  assert.equal(queueSummary(queue).confirmed.length, 57);
  assert.deepEqual(passedReasons(queue), [["Member 3", "Paiement déjà réglé"], ["Member 20", "Paiement déjà réglé"], ["Member 40", "Abonnement déjà renouvelé"]]);
});

test("a member with two rows is one step with the first row", () => {
  const queue = start([person(1, { periodId: "period-1" }), person(2), person(1, { periodId: "period-2" }), person(9, { memberId: "member-2" })]);
  assert.deepEqual(queue.steps, [id(1), id(2)]);
  assert.equal(shownMember(queue).start.periodId, "period-1");
});

test("going back and forth keeps each text, and a chosen language is the default only for members not opened yet", () => {
  let queue = next(start(people(3)));
  queue = previous(write(queue, 2, "Salut"));
  queue = changeDraft(queue, id(1), (draft) => ({ ...draft, language: "darija" }));
  queue = next(queue);
  assert.deepEqual([shownMember(queue).draft.text, shownMember(queue).draft.language], ["Salut", "fr"]);
  assert.equal(shownMember(next(queue)).draft.language, "darija");
  assert.equal(showStep(queue, -4).position, 0);
});

test("an uncertain save keeps its question and its key after going back", async () => {
  const saves = [];
  const save = (result) => async (key, body) => { saves.push({ key, body }); return result; };
  let queue = start(people(2));
  const { question } = shownMember(queue).draft;
  question.ask({ kind: "expiring", language: "fr", periodId: null });
  await question.confirm(save({ ok: false, reason: "uncertain" }));
  queue = next(changeDraft(queue, id(1), (draft) => ({ ...draft, asked: "uncertain" })));
  assert.deepEqual(passedReasons(queue)[0], ["Member 1", "Enregistrement non confirmé"]);
  queue = receiveState(previous(queue), id(1), skipped("renewed"));
  const { draft } = shownMember(queue);
  assert.equal(draft.asked, "uncertain");
  assert.deepEqual(await draft.question.confirm(save({ ok: true })), { kind: "saved" });
  assert.deepEqual(saves[1], saves[0]);
});

test("changed facts keep the edited text and ask to read it again until it is edited", () => {
  let queue = receiveState(start(people(1)), id(1), current(1));
  queue = receiveState(write(queue, 1, "Salut"), id(1), current(1));
  assert.equal(stateMessage(shownMember(queue), current(1)), "");
  queue = receiveState(queue, id(1), current(1, { date: "2027-01-05" }));
  assert.equal(shownMember(queue).draft.text, "Salut");
  assert.equal(stateMessage(shownMember(queue), current(1)), "Les informations ont changé. Relisez votre message.");
  assert.equal(stateMessage(shownMember(write(queue, 1, "Salut !")), current(1)), "");
  const untouched = receiveState(receiveState(start(people(1)), id(1), current(1)), id(1), current(1, { date: "2027-01-05" }));
  assert.equal(stateMessage(shownMember(untouched), current(1)), "", "a prepared text follows the new facts");
});

test("a confirmed member stays confirmed whatever a later read says", () => {
  for (const outcome of [skipped("renewed"), { result: "denied", reason: "access" }, current(1, { phone: null }), { result: "unavailable" }]) {
    const queue = receiveState(confirmMember(start(people(1)), id(1)), id(1), outcome);
    assert.deepEqual(Object.values(queueSummary(queue)).map((list) => list.length), [1, 0, 0]);
  }
});

test("members without a usable number are never steps, and an added number adds one", () => {
  let queue = start([person(1, { phone: null }), person(2), person(3, { phone: "inconnu" })]);
  assert.deepEqual(queue.steps, [id(2)]);
  queue = addNumber(next(queue), id(1), PHONE);
  assert.equal(shownMember(queue), null, "the summary stays open");
  assert.deepEqual(queue.steps, [id(2), id(1)]);
  assert.deepEqual(queueSummary(queue).withoutNumber.map(({ name, numberAdded }) => [name, numberAdded]), [["Member 1", true], ["Member 3", false]]);
  queue = showMember(queue, id(1));
  assert.deepEqual([shownMember(queue).name, queue.position], ["Member 1", 1]);
  assert.deepEqual(passedReasons(next(queue)), [["Member 1", "Sans confirmation"], ["Member 2", "Sans confirmation"]]);
  assert.equal(showMember(queue, id(3)), queue);
});

test("a number that disappeared is told and moves the member to the list without a number", () => {
  const lost = current(1, { phone: null });
  const queue = receiveState(start(people(2)), id(1), lost);
  assert.equal(stateMessage(shownMember(queue), lost), "Le numéro de ce membre a été supprimé.");
  assert.deepEqual(queueSummary(queue).withoutNumber.map(({ name }) => name), ["Member 1"]);
  assert.equal(queue.steps.length, 2, "the count does not move");
  const again = rememberPhone(queue, id(1), PHONE);
  assert.equal(stateMessage(shownMember(again), lost), "");
  assert.deepEqual(queueSummary(again).withoutNumber, []);
});

test("nobody with a number or an empty list opens the summary", () => {
  assert.equal(shownMember(start([])), null);
  const queue = start([person(1, { phone: null })]);
  assert.equal(shownMember(queue), null);
  assert.equal(queueSummary(queue).withoutNumber.length, 1);
});

test("each reason has its own French sentence and its own line in the summary", () => {
  const expected = [
    [skipped("paid"), /déjà réglé/, "Paiement déjà réglé"],
    [skipped("renewed"), /déjà renouvelé/, "Abonnement déjà renouvelé"],
    [skipped("moved"), /changé de site/, "A changé de site"],
    [skipped("cancelled"), /est annulé/, "Abonnement ou paiement annulé"],
    [skipped("gone"), /n’est plus dans cette liste/, "N’est plus dans la liste"],
    [{ result: "denied", reason: "access" }, /^Vous n’avez plus accès à ce membre\.$/, "Accès perdu"],
    [{ result: "denied", reason: "session" }, /Reconnectez-vous/, "Sans confirmation"],
    [{ result: "unavailable" }, /^Nous n’avons pas pu vérifier ce membre\.$/, "Sans confirmation"],
  ];
  for (const [outcome, sentence, line] of expected) {
    const queue = receiveState(start(people(1)), id(1), outcome);
    assert.match(stateMessage(shownMember(queue), outcome), sentence);
    assert.deepEqual(passedReasons(queue), [["Member 1", line]]);
  }
  assert.equal(stateMessage(shownMember(start(people(1))), null), "Vérification…");
  assert.deepEqual(passedReasons(stopMember(start(people(1)), id(1), "cancelled")), [["Member 1", "Abonnement ou paiement annulé"]]);
  assert.deepEqual(passedReasons(passOver(start(people(1)), id(1))), [["Member 1", "Passé"]]);
});

test("closing asks only for an edited text of a member who can still be reminded", () => {
  const queue = start(people(1));
  const edited = passOver(write(queue, 1, "Salut"), id(1));
  assert.equal(hasUnansweredText(queue), false);
  assert.equal(hasUnansweredText(edited), true, "a text of a member who is not shown counts too");
  assert.equal(hasUnansweredText(confirmMember(edited, id(1))), false);
  assert.equal(hasUnansweredText(receiveState(edited, id(1), skipped("paid"))), false);
});
