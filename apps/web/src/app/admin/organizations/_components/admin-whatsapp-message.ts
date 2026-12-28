import { whatsappDigits, whatsappHref } from "../../../dashboard/_components/member-message/link.ts";
import type { AdminWhatsappTarget } from "../../../../lib/api/admin-subscriptions.ts";

export type AdminWhatsappLanguage = "fr" | "darija" | "en";

export const ADMIN_WHATSAPP_LANGUAGES: readonly { readonly value: AdminWhatsappLanguage; readonly label: string }[] = [
  { value: "fr", label: "Français" },
  { value: "darija", label: "Darija" },
  { value: "en", label: "English" },
];

function formatEndDate(endsAt: string | null, timeZone: string, locale: string): string | null {
  if (!endsAt) return null;
  const date = new Date(endsAt);
  if (Number.isNaN(date.getTime())) return null;
  return new Intl.DateTimeFormat(locale, { day: "numeric", month: "long", year: "numeric", timeZone }).format(date);
}

export function buildOwnerWhatsappMessage(target: AdminWhatsappTarget, language: AdminWhatsappLanguage): string {
  const owner = target.ownerName?.trim() || (language === "en" ? "there" : "");
  const gym = target.organizationName;
  const plan = target.planName ?? "GymTrack";
  const ended = target.subscriptionState === "expired";

  if (language === "darija") {
    const endText = formatEndDate(target.endsAt, target.timezone, "fr-MA");
    const greeting = owner ? `Salam ${owner},` : "Salam,";
    if (ended && endText) {
      return `${greeting} l-abonnement GymTrack dyal ${gym} (${plan}) sala nhar ${endText}. Tqder t-tawasel m3ana bach njeddo l-abonnement.`;
    }
    if (endText) {
      return `${greeting} l-abonnement GymTrack dyal ${gym} (${plan}) ghadi ysali nhar ${endText}. Tqder t-tawasel m3ana bach njeddo l-abonnement.`;
    }
    return `${greeting} kan-tawaslo m3ak b-khosos l-abonnement GymTrack dyal ${gym} (${plan}).`;
  }

  if (language === "en") {
    const endText = formatEndDate(target.endsAt, target.timezone, "en-GB");
    const greeting = `Hello ${owner},`;
    if (ended && endText) {
      return `${greeting} the GymTrack ${plan} subscription for ${gym} ended on ${endText}. Please reply to arrange your renewal.`;
    }
    if (endText) {
      return `${greeting} the GymTrack ${plan} subscription for ${gym} ends on ${endText}. Please reply to arrange your renewal.`;
    }
    return `${greeting} we are reaching out regarding the GymTrack ${plan} subscription for ${gym}.`;
  }

  const endText = formatEndDate(target.endsAt, target.timezone, "fr-MA");
  const greeting = owner ? `Bonjour ${owner},` : "Bonjour,";
  if (ended && endText) {
    return `${greeting} l\u2019abonnement GymTrack (${plan}) de ${gym} s\u2019est termin\u00e9 le ${endText}. Vous pouvez nous r\u00e9pondre pour le renouveler.`;
  }
  if (endText) {
    return `${greeting} l\u2019abonnement GymTrack (${plan}) de ${gym} se termine le ${endText}. Vous pouvez nous r\u00e9pondre pour le renouveler.`;
  }
  return `${greeting} nous vous contactons au sujet de l\u2019abonnement GymTrack (${plan}) de ${gym}.`;
}

export function hasValidOwnerWhatsappPhone(phone: string | null): boolean {
  return Boolean(whatsappDigits(phone));
}

export function buildOwnerWhatsappHref(phone: string | null, message: string): string {
  if (!phone) return "";
  return whatsappHref(phone, message);
}
