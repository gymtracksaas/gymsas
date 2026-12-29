"use server";

import { createCustomerApiRequester, type CustomerFailure } from "@/lib/api/customer-api";
import { checkedText, messageKeys, type MessageKey, type MessageText } from "../_components/member-message/message-templates.ts";
import { parseSavedText } from "../_components/member-message/saved-texts.ts";
import { messageLanguages, type MessageLanguage } from "../_components/member-message/texts.ts";
import { UNCERTAIN_RESTORE_MESSAGE, UNCERTAIN_SAVE_MESSAGE, type RestoreTextAction, type SaveTextAction } from "./contracts.ts";

const FAILED_MESSAGE = "Rien n’a été enregistré. Réessayez dans un instant.";
const refusals: Partial<Record<CustomerFailure, string>> = {
  unauthenticated: "Votre session est terminée. Reconnectez-vous. Rien n’a été enregistré.",
  forbidden: "Seul le propriétaire de la salle peut modifier ces textes. Rien n’a été enregistré.",
  "organization-inactive": "Cette salle est en lecture seule. Rien n’a été enregistré.",
  validation: "Ce texte a été refusé. Vérifiez-le, puis réessayez.",
};

const isKnown = (message: unknown, language: unknown) =>
  messageKeys.some((key) => key === message) && messageLanguages.some(({ key }) => key === language);

export async function saveMessageTextAction(
  organizationId: string, message: MessageKey, language: MessageLanguage, text: MessageText,
): ReturnType<SaveTextAction> {
  if (!isKnown(message, language) || typeof text?.body !== "string" || (text.closing !== null && typeof text.closing !== "string")) {
    return { ok: false, message: FAILED_MESSAGE };
  }
  const checked = checkedText(message, { body: text.body, closing: text.closing });
  if (!checked.ok) return { ok: false, field: checked.field, message: checked.problem };
  const result = await createCustomerApiRequester().mutate({
    path: `/message-texts/${message}/${language}`,
    organizationId,
    method: "PUT",
    body: checked.text,
    validateResponse: (value) => {
      const saved = parseSavedText(value);
      if (saved.message !== message || saved.language !== language) throw new Error("Wrong message text");
      return saved;
    },
  });
  if (result.ok) return { ok: true, saved: result.data };
  return { ok: false, message: result.failure === "uncertain-mutation" ? UNCERTAIN_SAVE_MESSAGE : refusals[result.failure] ?? FAILED_MESSAGE };
}

export async function restoreMessageTextAction(
  organizationId: string, message: MessageKey, language: MessageLanguage,
): ReturnType<RestoreTextAction> {
  if (!isKnown(message, language)) return { ok: false, message: FAILED_MESSAGE };
  const result = await createCustomerApiRequester().mutate({
    path: `/message-texts/${message}/${language}`,
    organizationId,
    method: "DELETE",
    validateResponse: () => null,
  });
  if (result.ok) return { ok: true };
  return { ok: false, message: result.failure === "uncertain-mutation" ? UNCERTAIN_RESTORE_MESSAGE : refusals[result.failure] ?? FAILED_MESSAGE };
}
