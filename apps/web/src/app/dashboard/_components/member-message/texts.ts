import { formatMad, formatSiteDate } from "../../../../lib/format.ts";
import { englishReceipt, englishTexts } from "./english.ts";

export const messageLanguages = [
  { key: "fr", label: "Français", lang: "fr-MA" },
  { key: "darija", label: "Darija", lang: "ary-Latn" },
  { key: "en", label: "English", lang: "en" },
] as const;

export type MessageLanguage = typeof messageLanguages[number]["key"];

type TextValues = { name: string; gym: string; date: string; amount: string };
export type ReminderTexts = Record<"ending" | "ended" | "payment" | "receipt", (values: TextValues) => string>;

export interface ReceiptWords {
  title: string;
  freeTitle: string;
  member: string;
  plan: string;
  period: string;
  membershipEnds: string;
  renewalFrom: string;
  amount: string;
  receipt: string;
  free: string;
  recorded: string;
  recordedFree: string;
  exempt: string;
  cancelled: string;
  months: (count: number) => string;
  separator: string;
}

const texts: Record<MessageLanguage, ReminderTexts> = {
  fr: {
    ending: ({ name, gym, date }) => `Bonjour ${name}, votre abonnement chez ${gym} se termine le ${date}. Pensez à le renouveler lors de votre prochain passage. Merci !`,
    ended: ({ name, gym, date }) => `Bonjour ${name}, votre abonnement chez ${gym} a pris fin le ${date}. Vous pouvez le renouveler lors de votre prochain passage. Merci !`,
    payment: ({ name, gym, amount }) => `Bonjour ${name}, il reste ${amount} à régler pour votre abonnement chez ${gym}. Vous pouvez payer lors de votre prochain passage. Merci !`,
    receipt: ({ name, gym }) => `Bonjour ${name}, voici votre reçu de ${gym}. Merci !`,
  },
  darija: {
    ending: ({ name, gym, date }) => `Salam ${name}, l'abonnement dyalek f ${gym} ghadi ysali nhar ${date}. T9der tjeddedo mlli tji l la salle. Chokran!`,
    ended: ({ name, gym, date }) => `Salam ${name}, l'abonnement dyalek f ${gym} sala nhar ${date}. T9der tjeddedo mlli tji l la salle. Chokran!`,
    payment: ({ name, gym, amount }) => `Salam ${name}, ba9i ${amount} f l'abonnement dyalek f ${gym}. T9der tkhelles mlli tji l la salle. Chokran!`,
    receipt: ({ name, gym }) => `Salam ${name}, hada reçu dyalek mn ${gym}. Chokran!`,
  },
  en: englishTexts,
};

export const receiptWords: Record<MessageLanguage, ReceiptWords> = {
  fr: {
    title: "Reçu d’encaissement",
    freeTitle: "Reçu d’inscription",
    member: "Membre",
    plan: "Formule",
    period: "Période",
    membershipEnds: "Fin d'abonnement",
    renewalFrom: "Renouvellement à partir du",
    amount: "Montant",
    receipt: "Reçu",
    free: "Formule gratuite",
    recorded: "Encaissé le",
    recordedFree: "Enregistré le",
    exempt: "Exonéré",
    cancelled: "Paiement annulé",
    months: () => "mois",
    separator: " : ",
  },
  darija: {
    title: "Reçu dyal lkhlass",
    freeTitle: "Reçu dyal ttesjil",
    member: "L3odw",
    plan: "Formule",
    period: "Lmodda",
    membershipEnds: "L'abonnement kaysali",
    renewalFrom: "T9der tjedded mn",
    amount: "Lmeblegh",
    receipt: "Reçu",
    free: "Formule fabor",
    recorded: "Tkhelles nhar",
    recordedFree: "Ttsejjel nhar",
    exempt: "Bla khlass",
    cancelled: "Lkhlass tlgha",
    months: (count) => count === 1 ? "chher" : "chhour",
    separator: ": ",
  },
  en: englishReceipt,
};

export interface MessageFacts {
  name: string;
  gym: string;
  endDate: string | null;
  ended: boolean;
  amountMinor: string | null;
}

export function owesMoney(amountMinor: string | null): amountMinor is string {
  return amountMinor !== null && /^\d*[1-9]\d*$/.test(amountMinor);
}

export function reminderMessage(language: MessageLanguage, { name, gym, endDate, ended, amountMinor }: MessageFacts): string {
  const values = { name: name.trim(), gym, date: endDate ? formatSiteDate(endDate) : "", amount: "" };
  if (owesMoney(amountMinor)) return texts[language].payment({ ...values, amount: formatMad(amountMinor) });
  if (!values.date) return "";
  return ended ? texts[language].ended(values) : texts[language].ending(values);
}

export function receiptIntroduction(language: MessageLanguage, { name, gym }: Pick<MessageFacts, "name" | "gym">): string {
  return texts[language].receipt({ name: name.trim(), gym, date: "", amount: "" });
}
