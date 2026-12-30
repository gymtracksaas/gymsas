import { isLongMessage, whatsappHref } from "../app/dashboard/_components/member-message/link.ts";
import { normalizePhone } from "./phone.ts";

export const GYMTRACK_WHATSAPP_LABEL = "Contacter GymTrack sur WhatsApp";

export type GymtrackContactContext =
  | "trial_form"
  | "trial_confirmation"
  | "trial_error"
  | "subscription"
  | "subscription_ending_soon"
  | "subscription_expired"
  | "suspension"
  | "member_import";

export interface GymtrackWhatsappContact {
  readonly phone: string;
  readonly displayPhone: string;
  readonly digits: string;
}

const MAX_GYM_NAME_LENGTH = 120;
const MAX_PLAN_NAME_LENGTH = 80;

function cleanLabel(value: string | null | undefined, maxLength: number): string {
  if (typeof value !== "string") return "";
  const compact = value.trim().replace(/\s+/g, " ");
  if (!compact) return "";
  const chars = [...compact];
  return chars.length > maxLength ? chars.slice(0, maxLength).join("").trimEnd() : compact;
}

export function formatReadablePhone(phone: string): string {
  const moroccan = /^\+212([5-7])([0-9]{2})([0-9]{2})([0-9]{2})([0-9]{2})$/.exec(phone);
  if (moroccan) {
    return `+212 ${moroccan[1]} ${moroccan[2]} ${moroccan[3]} ${moroccan[4]} ${moroccan[5]}`;
  }
  return phone;
}

export function resolveGymtrackWhatsappContact(raw?: string | null): GymtrackWhatsappContact | null {
  const source = raw !== undefined ? raw : process.env.NEXT_PUBLIC_GYMTRACK_WHATSAPP_PHONE;
  if (typeof source !== "string" || source.trim().length === 0) return null;
  const phone = normalizePhone(source);
  if (!phone) return null;
  return {
    phone,
    displayPhone: formatReadablePhone(phone),
    digits: phone.slice(1),
  };
}

export function buildGymtrackWhatsappMessage(input: {
  context: GymtrackContactContext;
  gymName?: string | null;
  planName?: string | null;
}): string {
  const gym = cleanLabel(input.gymName, MAX_GYM_NAME_LENGTH);
  const plan = cleanLabel(input.planName, MAX_PLAN_NAME_LENGTH);

  switch (input.context) {
    case "trial_confirmation":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, je viens d\u2019envoyer une demande d\u2019essai gratuit pour ${gym} et j\u2019aimerais \u00e9changer avec vous.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, je viens d\u2019envoyer une demande d\u2019essai gratuit et j\u2019aimerais \u00e9changer avec vous.";
    case "trial_form":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, j\u2019ai une question au sujet de l\u2019essai gratuit pour ${gym}.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, j\u2019ai une question au sujet de l\u2019essai gratuit.";
    case "trial_error":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, je n\u2019ai pas pu envoyer la demande d\u2019essai gratuit pour ${gym} et j\u2019aimerais vous contacter.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, je n\u2019ai pas pu envoyer ma demande d\u2019essai gratuit et j\u2019aimerais vous contacter.";
    case "subscription_ending_soon":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, l\u2019abonnement GymTrack de ${gym} arrive bient\u00f4t \u00e0 \u00e9ch\u00e9ance et je souhaite le renouveler.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, mon abonnement GymTrack arrive bient\u00f4t \u00e0 \u00e9ch\u00e9ance et je souhaite le renouveler.";
    case "subscription_expired":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, l\u2019abonnement GymTrack de ${gym} est arriv\u00e9 \u00e0 \u00e9ch\u00e9ance et je souhaite le renouveler.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, mon abonnement GymTrack est arriv\u00e9 \u00e0 \u00e9ch\u00e9ance et je souhaite le renouveler.";
    case "subscription": {
      const planSuffix = plan ? ` (${plan})` : "";
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, je vous contacte au sujet de l\u2019abonnement GymTrack${planSuffix} de ${gym}.`
        : `Bonjour l\u2019\u00e9quipe GymTrack, je vous contacte au sujet de mon abonnement GymTrack${planSuffix}.`;
    }
    case "member_import":
      return gym
        ? `Bonjour l’équipe GymTrack, pouvez-vous préparer le fichier des membres de ${gym} ?`
        : "Bonjour l’équipe GymTrack, pouvez-vous préparer le fichier de mes membres ?";
    case "suspension":
      return gym
        ? `Bonjour l\u2019\u00e9quipe GymTrack, la salle ${gym} est suspendue et j\u2019aimerais \u00e9changer avec vous.`
        : "Bonjour l\u2019\u00e9quipe GymTrack, ma salle est suspendue et j\u2019aimerais \u00e9changer avec vous.";
  }
}

export function buildGymtrackWhatsappHref(contact: GymtrackWhatsappContact, message: string): string {
  return whatsappHref(contact.phone, message);
}

export function isGymtrackWhatsappMessageTooLong(contact: GymtrackWhatsappContact, message: string): boolean {
  return isLongMessage(contact.phone, message);
}
