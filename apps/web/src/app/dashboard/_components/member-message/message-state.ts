import type { ClosureDetails, MessageCheck, MessageCheckOutcome, ReceiptDetails, ReminderDetails } from "./check.ts";
import type { ReminderKind } from "./last-reminder.ts";
import { whatsappDigits } from "./link.ts";

export type ReminderFacts = {
  purpose: "reminder";
  periodId: string | null;
  dateKind: "membership-end" | "payment-due";
  status: ReminderDetails["status"];
  ended: boolean;
  endDate: string | null;
  dueDate: string | null;
  amountMinor: string | null;
};

export type ReceiptFacts = {
  purpose: "receipt";
  paymentId: string | null;
  status: ReceiptDetails["status"];
  startDate: string;
  endDate: string;
};

export type ClosureFacts = {
  purpose: "closure";
  endDate: string;
};

export type MessageState = {
  phone: string | null;
  facts: ReminderFacts | ReceiptFacts | ClosureFacts;
  lock: "hidden" | "denied" | null;
};

export function reminderKind({ dateKind, ended }: ReminderFacts): ReminderKind {
  if (dateKind === "payment-due") return "overdue";
  return ended ? "expired" : "expiring";
}

export const SESSION_ENDED_MESSAGE = "Votre session est terminée. Reconnectez-vous.";
export const ACCESS_LOST_MESSAGE = "Vous n’avez plus accès à ce membre.";
export const HIDDEN_CHANGE_MESSAGE = "Ce reçu ou cet abonnement a changé. Demandez au propriétaire.";
export const BLOCKED_WINDOW_MESSAGE = "Votre navigateur a bloqué la fenêtre. Ouvrez WhatsApp avec ce lien ou copiez le message.";
export const NO_PHONE_MESSAGE = "Ce membre n'a pas de numéro. Demandez au propriétaire ou à un responsable de l'ajouter.";
export const LONG_MESSAGE_WARNING = "Ce message est long. WhatsApp peut le couper : copiez-le plutôt.";

export const stoppedMessages = {
  settled: "Ce paiement est déjà réglé. Ce rappel n’est plus utile.",
  renewed: "Cet abonnement est déjà renouvelé. Ce rappel n’est plus utile.",
  cancelled: "Cet abonnement ou ce paiement est annulé. Ce rappel n’est plus utile.",
} as const;

export function stoppedMessage({ facts, lock }: MessageState, isWelcome = false): string | null {
  if (lock === "hidden") return HIDDEN_CHANGE_MESSAGE;
  if (facts.purpose === "closure") return null;
  if (facts.purpose === "receipt") {
    if (facts.status !== "cancelled") return null;
    return isWelcome ? "Ce paiement a été annulé. Ce message n’est plus utile." : "Ce paiement a été annulé. Ce reçu ne peut plus être envoyé.";
  }
  return facts.status === "current" ? null : stoppedMessages[facts.status];
}

export function messageCheckBody({ phone, facts }: MessageState): MessageCheck | null {
  if (facts.purpose === "closure") {
    return { purpose: "closure", phone, endDate: facts.endDate };
  }
  if (facts.purpose === "receipt") {
    return { purpose: "receipt", phone, paymentId: facts.paymentId, startDate: facts.startDate, endDate: facts.endDate };
  }
  const { purpose, periodId, dateKind, ended, amountMinor } = facts;
  const date = dateKind === "payment-due" ? facts.dueDate : facts.endDate;
  return date ? { purpose, phone, periodId, dateKind, date, ended, amountMinor } : null;
}

function changedFacts(facts: MessageState["facts"], details: ReminderDetails | ReceiptDetails | ClosureDetails): MessageState["facts"] {
  if (facts.purpose === "closure") {
    return details.purpose === "closure" ? { ...facts, endDate: details.endDate } : facts;
  }
  if (facts.purpose === "receipt") {
    return details.purpose === "receipt"
      ? { ...facts, status: details.status, startDate: details.startDate, endDate: details.endDate }
      : facts;
  }
  if (details.purpose !== "reminder") return facts;
  return {
    ...facts,
    dateKind: facts.dateKind === "payment-due" && details.dueDate !== null ? "payment-due" : "membership-end",
    status: details.status,
    ended: details.ended,
    endDate: details.endDate,
    dueDate: details.dueDate,
    amountMinor: details.amountMinor,
  };
}

export function answeredState(state: MessageState, outcome: Exclude<MessageCheckOutcome, { result: "ready" }>): { state: MessageState; notice: string } {
  switch (outcome.result) {
    case "phone-changed":
      return {
        state: { ...state, phone: outcome.phone },
        notice: whatsappDigits(outcome.phone)
          ? "Le numéro a changé. Vérifiez-le, puis sélectionnez de nouveau Ouvrir WhatsApp."
          : "Le numéro de ce membre a été supprimé. Rien n’a été ouvert.",
      };
    case "details-changed": {
      const next = { ...state, phone: outcome.phone, facts: changedFacts(state.facts, outcome.details) };
      return {
        state: next,
        notice: stoppedMessage(next) ? "" : "Les informations ont changé. Vérifiez-les et relisez le message, puis sélectionnez de nouveau Ouvrir WhatsApp.",
      };
    }
    case "details-hidden":
      return { state: { ...state, lock: "hidden" }, notice: "" };
    case "denied":
      return {
        state: { ...state, phone: null, lock: "denied" },
        notice: outcome.reason === "session"
          ? `${SESSION_ENDED_MESSAGE} Rien n’a été ouvert.`
          : `${ACCESS_LOST_MESSAGE} Rien n’a été ouvert.`,
      };
    case "unavailable":
      return { state, notice: "La vérification n’a pas abouti. Rien n’a été ouvert. Votre texte est conservé." };
  }
}
