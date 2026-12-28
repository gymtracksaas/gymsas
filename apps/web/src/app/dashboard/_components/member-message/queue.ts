import { whatsappDigits } from "./link.ts";
import { ACCESS_LOST_MESSAGE, SESSION_ENDED_MESSAGE, stoppedMessages } from "./message-state.ts";
import type { ReminderPerson, ReminderStateOutcome, ShownReminder, SkipReason } from "./reminder-reads.ts";
import { newMessageDraft, type MessageDraft } from "./sent-question.ts";
import type { MessageLanguage } from "./texts.ts";

type PassReason = SkipReason | "denied";

export type QueueMember = {
  start: ReminderPerson;
  name: string;
  phone: string | null;
  opened: boolean;
  draft: MessageDraft;
  facts: string | null;
  factsChanged: boolean;
  confirmed: boolean;
  skipped: PassReason | null;
  passedOver: boolean;
  numberAdded: boolean;
};

export type ReminderQueue = {
  members: QueueMember[];
  steps: string[];
  position: number;
  visit: number;
  language: MessageLanguage;
};

const NUMBER_LOST_MESSAGE = "Le numéro de ce membre a été supprimé.";
const FACTS_CHANGED_MESSAGE = "Les informations ont changé. Relisez votre message.";
const STATE_UNAVAILABLE_MESSAGE = "Nous n’avons pas pu vérifier ce membre.";

const skipMessages: Record<SkipReason, string> = {
  paid: stoppedMessages.settled,
  renewed: stoppedMessages.renewed,
  cancelled: stoppedMessages.cancelled,
  moved: "Ce membre a changé de site. Ce rappel n’est plus utile.",
  gone: "Ce membre n’est plus dans cette liste. Ce rappel n’est plus utile.",
};

const passLabels: Record<PassReason, string> = {
  paid: "Paiement déjà réglé",
  renewed: "Abonnement déjà renouvelé",
  cancelled: "Abonnement ou paiement annulé",
  moved: "A changé de site",
  gone: "N’est plus dans la liste",
  denied: "Accès perdu",
};

const usable = (phone: string | null) => whatsappDigits(phone) !== null;

function change(queue: ReminderQueue, membershipId: string, update: (member: QueueMember) => QueueMember): ReminderQueue {
  return { ...queue, members: queue.members.map((member) => member.start.membershipId === membershipId ? update(member) : member) };
}

export function startQueue(people: ReminderPerson[], createKey: () => string): ReminderQueue {
  const seen = new Set<string>();
  const members = people.flatMap((start): QueueMember[] => {
    if (seen.has(start.memberId)) return [];
    seen.add(start.memberId);
    return [{
      start,
      name: start.name,
      phone: start.phone,
      opened: false,
      draft: newMessageDraft("fr", createKey),
      facts: null,
      factsChanged: false,
      confirmed: false,
      skipped: null,
      passedOver: false,
      numberAdded: false,
    }];
  });
  const steps = members.filter(({ phone }) => usable(phone)).map(({ start }) => start.membershipId);
  return showStep({ members, steps, position: 0, visit: 0, language: "fr" }, 0);
}

export function shownMember({ members, steps, position }: ReminderQueue): QueueMember | null {
  return members.find(({ start }) => start.membershipId === steps[position]) ?? null;
}

export function showStep(queue: ReminderQueue, wanted: number): ReminderQueue {
  const position = Math.max(0, Math.min(wanted, queue.steps.length));
  const next = { ...queue, position, visit: queue.visit + 1 };
  const membershipId = queue.steps[position];
  if (membershipId === undefined) return next;
  return change(next, membershipId, (member) => ({
    ...member,
    opened: true,
    numberAdded: false,
    draft: member.opened ? member.draft : { ...member.draft, language: queue.language },
  }));
}

export function showMember(queue: ReminderQueue, membershipId: string): ReminderQueue {
  const position = queue.steps.indexOf(membershipId);
  return position < 0 ? queue : showStep(queue, position);
}

export function passOver(queue: ReminderQueue, membershipId: string): ReminderQueue {
  const passed = change(queue, membershipId, (member) => ({ ...member, passedOver: true }));
  return showStep(passed, queue.position + 1);
}

export function changeDraft(queue: ReminderQueue, membershipId: string, update: (draft: MessageDraft) => MessageDraft): ReminderQueue {
  const member = queue.members.find(({ start }) => start.membershipId === membershipId);
  if (!member) return queue;
  const draft = update(member.draft);
  const language = draft.language === member.draft.language ? queue.language : draft.language;
  return change({ ...queue, language }, membershipId, (current) => ({
    ...current,
    draft,
    factsChanged: current.factsChanged && draft.text === member.draft.text,
    passedOver: current.passedOver && draft.asked === null,
  }));
}

function factsOf({ name, date, periodId, amountMinor }: ShownReminder): string {
  return JSON.stringify([name, date, periodId, amountMinor]);
}

export function receiveState(queue: ReminderQueue, membershipId: string, outcome: ReminderStateOutcome): ReminderQueue {
  if (outcome.result === "unavailable" || (outcome.result === "denied" && outcome.reason === "session")) return queue;
  return change(queue, membershipId, (member) => {
    if (outcome.result === "denied") return { ...member, skipped: "denied" };
    if (outcome.result === "skipped") return { ...member, skipped: outcome.reason };
    const facts = factsOf(outcome.item);
    return {
      ...member,
      name: outcome.item.name,
      phone: outcome.item.phone,
      facts,
      factsChanged: member.draft.text !== null && (member.factsChanged || (member.facts !== null && member.facts !== facts)),
      skipped: null,
    };
  });
}

export function stopMember(queue: ReminderQueue, membershipId: string, reason: SkipReason): ReminderQueue {
  return change(queue, membershipId, (member) => ({ ...member, skipped: reason }));
}

export function confirmMember(queue: ReminderQueue, membershipId: string): ReminderQueue {
  return change(queue, membershipId, (member) => ({ ...member, confirmed: true }));
}

export function rememberPhone(queue: ReminderQueue, membershipId: string, phone: string | null): ReminderQueue {
  return change(queue, membershipId, (member) => ({ ...member, phone }));
}

export function addNumber(queue: ReminderQueue, membershipId: string, phone: string | null): ReminderQueue {
  if (!usable(phone)) return rememberPhone(queue, membershipId, phone);
  const steps = queue.steps.includes(membershipId) ? queue.steps : [...queue.steps, membershipId];
  const position = queue.position === queue.steps.length ? steps.length : queue.position;
  return change({ ...queue, steps, position }, membershipId, (member) => ({ ...member, phone, numberAdded: true }));
}

export function hasUnansweredText({ members }: ReminderQueue): boolean {
  return members.some(({ confirmed, draft, skipped }) => draft.text !== null && !confirmed && skipped === null);
}

export function stateMessage({ factsChanged, phone }: QueueMember, outcome: ReminderStateOutcome | null): string {
  if (!outcome) return "Vérification…";
  if (outcome.result === "unavailable") return STATE_UNAVAILABLE_MESSAGE;
  if (outcome.result === "denied") return outcome.reason === "session" ? SESSION_ENDED_MESSAGE : ACCESS_LOST_MESSAGE;
  if (outcome.result === "skipped") return skipMessages[outcome.reason];
  const lost = !usable(outcome.item.phone) && !usable(phone);
  return [lost ? NUMBER_LOST_MESSAGE : "", factsChanged ? FACTS_CHANGED_MESSAGE : ""].filter(Boolean).join(" ");
}

function passLabel({ draft, passedOver, skipped }: QueueMember): string {
  if (draft.asked === "uncertain") return "Enregistrement non confirmé";
  if (skipped) return passLabels[skipped];
  return passedOver ? "Passé" : "Sans confirmation";
}

export function queueSummary({ members }: ReminderQueue) {
  const confirmed: QueueMember[] = [];
  const passed: { member: QueueMember; reason: string }[] = [];
  const withoutNumber: QueueMember[] = [];
  for (const member of members) {
    if (member.confirmed) confirmed.push(member);
    else if (member.skipped === null && (member.numberAdded || !usable(member.phone))) withoutNumber.push(member);
    else passed.push({ member, reason: passLabel(member) });
  }
  return { confirmed, passed, withoutNumber };
}
