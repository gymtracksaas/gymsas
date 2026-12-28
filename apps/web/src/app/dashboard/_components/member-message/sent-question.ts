import type { SentReminder } from "./last-reminder.ts";

export type ConfirmRefusal = "session" | "access" | "inactive" | "failed" | "uncertain";
export type ConfirmReminderResult = { ok: true } | { ok: false; reason: ConfirmRefusal };
type SentAnswer =
  | { kind: "ignored" }
  | { kind: "saved" }
  | { kind: "refused"; reason: ConfirmRefusal; open: boolean; uncertain: boolean; notice: string };

const UNCERTAIN_NOTICE = "Nous n’avons pas pu confirmer l’enregistrement. Réessayez.";
const FAILED_NOTICE = "Le rappel n’a pas pu être enregistré. Réessayez.";
const closedNotices = {
  session: "Votre session est terminée. Reconnectez-vous.",
  access: "Vous n’avez plus accès à ce membre.",
  inactive: "Cette salle est en lecture seule.",
} as const;

function refusalNotice(reason: ConfirmRefusal, triedBefore: boolean): string {
  if (reason === "uncertain") return UNCERTAIN_NOTICE;
  if (reason === "failed") return triedBefore ? UNCERTAIN_NOTICE : FAILED_NOTICE;
  return `${closedNotices[reason]} ${triedBefore ? "Une tentative précédente a peut-être été enregistrée." : "Rien n’a été enregistré."}`;
}

export function createSentQuestion(createKey: () => string) {
  let question: { key: string; reminder: SentReminder; uncertain: boolean } | null = null;
  let saving = false;

  function ask(reminder: SentReminder) {
    if (saving || question?.uncertain) return;
    question = { key: question?.key ?? createKey(), reminder, uncertain: false };
  }

  function dismiss() {
    if (!saving) question = null;
  }

  async function confirm(save: (key: string, reminder: SentReminder) => Promise<ConfirmReminderResult>): Promise<SentAnswer> {
    if (saving || !question) return { kind: "ignored" };
    const current = question;
    saving = true;
    let result: ConfirmReminderResult;
    try {
      result = await save(current.key, current.reminder);
    } catch {
      result = { ok: false, reason: "uncertain" };
    }
    saving = false;
    if (result.ok) {
      question = null;
      return { kind: "saved" };
    }
    const { reason } = result;
    const open = reason === "uncertain" || reason === "failed";
    const uncertain = current.uncertain || reason === "uncertain";
    question = open ? { ...current, uncertain } : null;
    return { kind: "refused", reason, open, uncertain, notice: refusalNotice(reason, current.uncertain) };
  }

  return { ask, dismiss, confirm };
}
