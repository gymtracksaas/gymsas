import { englishReceipt, englishTexts, insuranceEnglish } from "./english.ts";

export const messageLanguages = [
  { key: "fr", label: "Français", lang: "fr-MA" },
  { key: "darija", label: "Darija", lang: "ary-Latn" },
  { key: "en", label: "English", lang: "en" },
] as const;

export type MessageLanguage = typeof messageLanguages[number]["key"];

export type DefaultTexts = Record<"welcome" | "ending" | "comeback" | "unpaid" | "receipt" | "closure", string>;

export interface ReceiptWords {
  title: string;
  freeTitle: string;
  member: string;
  plan: string;
  period: string;
  membershipEnds: string;
  renewalFrom: string;
  amount: string;
  normalPrice: string;
  reduction: string;
  supplement: string;
  receipt: string;
  free: string;
  recorded: string;
  recordedFree: string;
  exempt: string;
  cancelled: string;
  months: (count: number) => string;
  separator: string;
}

export const defaultTexts: Record<MessageLanguage, DefaultTexts> = {
  fr: {
    welcome: "Bienvenue chez {salle}, {prenom} ! Votre code membre est {code}. Bon entraînement !",
    ending: "Bonjour {prenom}, votre abonnement chez {salle} se termine le {date}. Pensez à le renouveler lors de votre prochain passage. Merci !",
    comeback: "Bonjour {prenom}, votre abonnement chez {salle} a pris fin le {date}. Vous pouvez le renouveler lors de votre prochain passage. Merci !",
    unpaid: "Bonjour {prenom}, il reste {montant} à régler pour votre abonnement chez {salle}. Vous pouvez payer lors de votre prochain passage. Merci !",
    receipt: "Bonjour {prenom}, voici votre reçu de {salle}. Merci !",
    closure: "Bonjour {prenom}, votre abonnement chez {salle} est prolongé jusqu’au {date} suite à la fermeture de la salle. Merci de votre compréhension !",
  },
  darija: {
    welcome: "Mer7ba bik f {salle}, {prenom}! Lcode dyalek houwa {code}. Tadrib mowaffa9!",
    ending: "Salam {prenom}, l'abonnement dyalek f {salle} ghadi ysali nhar {date}. T9der tjeddedo mlli tji l la salle. Chokran!",
    comeback: "Salam {prenom}, l'abonnement dyalek f {salle} sala nhar {date}. T9der tjeddedo mlli tji l la salle. Chokran!",
    unpaid: "Salam {prenom}, ba9i {montant} f l'abonnement dyalek f {salle}. T9der tkhelles mlli tji l la salle. Chokran!",
    receipt: "Salam {prenom}, hada reçu dyalek mn {salle}. Chokran!",
    closure: "Salam {prenom}, l'abonnement dyalek f {salle} tmded hta l nhar {date} b sabab lghar9a dyal la salle. Chokran!",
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
    normalPrice: "Prix normal",
    reduction: "Réduction",
    supplement: "Supplément",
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
    normalPrice: "Taman l3adi",
    reduction: "Tkhfid",
    supplement: "Zyada",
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

export const collectedWords: Record<MessageLanguage, { insurance: string; membership: string; notCollected: string; lifetime: string }> = {
  fr: { insurance: "Assurance", membership: "Abonnement", notCollected: "Non encaissé dans ce reçu", lifetime: "à vie" },
  darija: { insurance: "Assurance", membership: "Abonnement", notCollected: "Ma tkhellesch f had reçu", lifetime: "dima" },
  en: insuranceEnglish,
};

export function owesMoney(amountMinor: string | null): amountMinor is string {
  return amountMinor !== null && /^0*[1-9]\d*$/.test(amountMinor);
}
