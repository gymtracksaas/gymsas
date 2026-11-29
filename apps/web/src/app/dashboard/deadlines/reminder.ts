import { whatsappHref } from "./receipt.ts";

export type ReminderKind = "expiring" | "expired";

const DATE = /^\d{4}-\d{2}-\d{2}$/;

const frenchDate = (value: string) => value.split("-").reverse().join("/");

export function reminderText(name: string, date: string, kind: ReminderKind): string {
  if (!name.trim() || !DATE.test(date)) return "";
  const when = frenchDate(date);
  return kind === "expired"
    ? `Bonjour ${name.trim()}, votre abonnement Gymtrack a expiré le ${when}. Passez le renouveler dès votre prochain passage à la salle. Merci !`
    : `Bonjour ${name.trim()}, votre abonnement Gymtrack se termine le ${when}. Pensez à le renouveler dès votre prochain passage à la salle. Merci !`;
}

export function reminderHref(phone: string | null, name: string, date: string, kind: ReminderKind): string {
  const text = reminderText(name, date, kind);
  if (!phone || !text) return "";
  return whatsappHref(phone, text);
}
