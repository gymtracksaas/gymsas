import type { MessageCheckOutcome, RefusedOutcome } from "../_components/member-message/check.ts";
import { whatsappDigits } from "../_components/member-message/link.ts";
import type { createWhatsappOpener, MessageWindow, OpenResult } from "../_components/member-message/window-flow.ts";
import { detailedReceiptText, type DetailedReceipt } from "./contracts.ts";

export type ReceiptCheck = { result: "ready"; receipt: DetailedReceipt } | RefusedOutcome;

function shareOutcome(shown: DetailedReceipt, answer: ReceiptCheck): MessageCheckOutcome {
  if (answer.result !== "ready") return answer;
  const { receipt } = answer, { phone } = receipt;
  if (detailedReceiptText(receipt) !== detailedReceiptText(shown)) return {
    result: "details-changed", phone,
    details: { purpose: "receipt", status: receipt.cancelledAt ? "cancelled" : "valid", startDate: receipt.periodStart ?? "", endDate: receipt.periodEnd ?? "" },
  };
  if (phone === null || whatsappDigits(phone) !== whatsappDigits(shown.phone)) return { result: "phone-changed", phone };
  return { result: "ready", phone };
}

function untilAborted<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.addEventListener("abort", () => reject(new Error("Receipt check stopped")), { once: true });
    work.then(resolve, reject);
  });
}

export async function openCheckedReceipt({ opener, shown, message, openWindow, read, isCurrent }: {
  opener: ReturnType<typeof createWhatsappOpener>; shown: DetailedReceipt; message: string;
  openWindow: () => MessageWindow | null; read: () => Promise<ReceiptCheck>; isCurrent: () => boolean;
}): Promise<{ result: OpenResult; latest: DetailedReceipt | null }> {
  const answers: ReceiptCheck[] = [];
  const result = await opener.open({
    message, openWindow, isCurrent,
    check: async (signal) => {
      const answer = await untilAborted(read(), signal);
      answers.push(answer);
      return shareOutcome(shown, answer);
    },
  });
  const [answer] = answers;
  return { result, latest: answer?.result === "ready" ? answer.receipt : null };
}

export function refusedNotice(outcome: Exclude<MessageCheckOutcome, { result: "ready" }>): string {
  if (outcome.result === "unavailable") return "Vérification impossible. Réessayez.";
  if (outcome.result === "phone-changed") return outcome.phone === null
    ? "Ce membre n’a plus de numéro accessible. WhatsApp n’a pas été ouvert."
    : "Le numéro du membre a changé. WhatsApp n’a pas été ouvert. Vérifiez, puis cliquez de nouveau.";
  if (outcome.result === "details-changed") return "Ce reçu a changé. WhatsApp n’a pas été ouvert. Vérifiez le nouveau texte, puis cliquez de nouveau.";
  if (outcome.result === "denied" && outcome.reason === "session") return "Votre session est terminée. Reconnectez-vous.";
  return "Ce reçu n’est plus accessible.";
}
