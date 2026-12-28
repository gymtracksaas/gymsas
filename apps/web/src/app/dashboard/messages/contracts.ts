import type { MessageKey, MessageText, SavedText, TextField } from "../_components/member-message/message-templates.ts";
import type { MessageLanguage } from "../_components/member-message/texts.ts";

export const MESSAGES_PATH = "/dashboard/messages";
export const UNCERTAIN_SAVE_MESSAGE = "Nous n’avons pas pu confirmer l’enregistrement. Votre texte est conservé ici. Réessayez.";
export const UNCERTAIN_RESTORE_MESSAGE = "Nous n’avons pas pu confirmer ce changement. Réessayez.";

type Refusal = { ok: false; message: string; field?: TextField };
export type SaveTextAction = (
  organizationId: string, message: MessageKey, language: MessageLanguage, text: MessageText,
) => Promise<{ ok: true; saved: SavedText } | Refusal>;
export type RestoreTextAction = (
  organizationId: string, message: MessageKey, language: MessageLanguage,
) => Promise<{ ok: true } | Refusal>;
