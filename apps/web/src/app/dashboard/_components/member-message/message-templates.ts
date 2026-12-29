import { formatMad, formatSiteDate } from "../../../../lib/format.ts";
import { defaultTexts, owesMoney, type MessageLanguage } from "./texts.ts";

export const messageKeys = ["welcome", "ending", "comeback", "unpaid", "receipt", "closure"] as const;
export type MessageKey = typeof messageKeys[number];

export const messageLabels: Record<MessageKey, string> = {
  welcome: "Bienvenue",
  ending: "Fin d’abonnement proche",
  comeback: "Invitation à revenir",
  unpaid: "Paiement à régler",
  receipt: "Reçu",
  closure: "Fermeture de la salle",
};

export const detailLabels = {
  prenom: "Prénom",
  salle: "Nom de la salle",
  code: "Code du membre",
  date: "Fin d’abonnement",
  montant: "Montant à payer",
} as const;
export type DetailKey = keyof typeof detailLabels;

const missingLabels: Record<DetailKey, string> = {
  prenom: "le prénom",
  salle: "le nom de la salle",
  code: "le code du membre",
  date: "la date de fin d’abonnement",
  montant: "le montant à payer",
};

export const allowedDetails: Record<MessageKey, readonly DetailKey[]> = {
  welcome: ["prenom", "salle", "code", "date"],
  ending: ["prenom", "salle", "code", "date"],
  comeback: ["prenom", "salle", "code", "date"],
  unpaid: ["prenom", "salle", "code", "montant"],
  receipt: ["prenom", "salle", "code"],
  closure: ["prenom", "salle", "code", "date"],
};

const TEXT_LIMIT = 600;
const RECEIPT_PART_LIMIT = 250;

export type MessageText = { body: string; closing: string | null };
export type SavedText = MessageText & { message: MessageKey; language: MessageLanguage };
export type TextField = keyof MessageText;
type CheckedText = { ok: true; text: MessageText } | { ok: false; field: TextField; problem: string };
type DetailValues = Record<DetailKey, string | null>;

export function textLimit(message: MessageKey): number {
  return message === "receipt" ? RECEIPT_PART_LIMIT : TEXT_LIMIT;
}

export function normalizedText(text: string): string {
  return text.replace(/\r\n?/g, "\n").trim();
}

export function textLength(text: string): number {
  return [...normalizedText(text)].length;
}

function detailProblem(message: MessageKey, text: string): string | null {
  const used = Array.from(text.matchAll(/\{([^{}]*)\}/g), (match) => match[1] ?? "");
  const allowed: readonly string[] = allowedDetails[message];
  const refused = used.find((name) => !allowed.includes(name));
  if (refused !== undefined && Object.hasOwn(detailLabels, refused)) return `Le détail {${refused}} n’est pas disponible pour ce message. Effacez-le.`;
  if (refused !== undefined && /^[\p{L}\p{N}_ -]{1,30}$/u.test(refused)) return `Le détail {${refused}} n’existe pas. Utilisez les boutons pour ajouter un détail.`;
  const braces = /[{}]/.test(text.replace(/\{([^{}]*)\}/g, ""));
  return refused !== undefined || braces ? "Les signes { et } servent seulement aux détails. Utilisez les boutons pour ajouter un détail." : null;
}

function textProblem(message: MessageKey, text: string): string | null {
  const length = [...text].length;
  const limit = textLimit(message);
  if (!length) return "Écrivez un texte.";
  if (length > limit) return `Ce texte est trop long : ${length} caractères, ${limit} au maximum.`;
  if (/[^\P{Cc}\n]|\p{Surrogate}/u.test(text)) return "Ce texte contient un caractère invisible refusé, par exemple une tabulation. Effacez-le.";
  return detailProblem(message, text);
}

export function checkedText(message: MessageKey, written: MessageText): CheckedText {
  const body = normalizedText(written.body);
  const closing = message === "receipt" && written.closing !== null ? normalizedText(written.closing) || null : null;
  const bodyProblem = textProblem(message, body);
  if (bodyProblem) return { ok: false, field: "body", problem: bodyProblem };
  const closingProblem = closing === null ? null : textProblem(message, closing);
  return closingProblem ? { ok: false, field: "closing", problem: closingProblem } : { ok: true, text: { body, closing } };
}

export function savedText(texts: readonly SavedText[], message: MessageKey, language: MessageLanguage): SavedText | null {
  return texts.find((text) => text.message === message && text.language === language) ?? null;
}

export function messageText(texts: readonly SavedText[], message: MessageKey, language: MessageLanguage): MessageText {
  return savedText(texts, message, language) ?? { body: defaultTexts[language][message], closing: null };
}

export function reminderMessageKey({ amountMinor, ended }: { amountMinor: string | null; ended: boolean }): MessageKey {
  if (owesMoney(amountMinor)) return "unpaid";
  return ended ? "comeback" : "ending";
}

export function detailValues({ amountMinor, endDate, firstName, gym, memberCode }: {
  amountMinor: string | null;
  endDate: string | null;
  firstName: string | null;
  gym: string;
  memberCode: string | null;
}): DetailValues {
  return {
    prenom: firstName,
    salle: gym,
    code: memberCode,
    date: endDate ? formatSiteDate(endDate) : null,
    montant: owesMoney(amountMinor) ? formatMad(amountMinor) : null,
  };
}

const isDetail = (name: string): name is DetailKey => Object.hasOwn(detailLabels, name);

export function fillText(template: string, values: DetailValues): { text: string; missing: DetailKey[] } {
  const missing = new Set<DetailKey>();
  const text = template.replace(/\{([a-z]+)\}/g, (token, name: string) => {
    if (!isDetail(name)) return token;
    const value = values[name]?.trim();
    if (!value) missing.add(name);
    return value || "";
  });
  return missing.size ? { text: "", missing: [...missing] } : { text, missing: [] };
}

export function missingNotice(missing: readonly DetailKey[]): string {
  const names = [...new Set(missing)].map((name) => missingLabels[name]);
  return names.length ? `Il manque ${names.join(" et ")}. Écrivez le message vous-même.` : "";
}

export function composedMessage(...parts: string[]): string {
  return parts.filter((part) => part.trim()).join("\n\n");
}
