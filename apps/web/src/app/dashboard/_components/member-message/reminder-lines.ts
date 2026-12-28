import { formatSiteDate, MOROCCO_TIME_ZONE } from "../../../../lib/format.ts";
import { dayAfter, siteToday } from "../../deadlines/receipt.ts";
import type { Reminder, ReminderKind } from "./last-reminder.ts";
import { messageLanguages } from "./texts.ts";

const kindLabels: Record<ReminderKind, string> = {
  expiring: "Abonnement bientôt terminé",
  expired: "Abonnement terminé",
  overdue: "Paiement à régler",
};

function sentMoment(sentAt: string, siteTimeZone: string) {
  const instant = new Date(sentAt);
  const timeZone = siteToday(siteTimeZone, instant) ? siteTimeZone : MOROCCO_TIME_ZONE;
  const time = new Intl.DateTimeFormat("fr-MA", { timeZone, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(instant);
  return { timeZone, day: siteToday(timeZone, instant), time };
}

const sender = ({ sentByName }: Reminder) => sentByName?.trim() || "un collègue";

export function recentReminderWarning(reminder: Reminder, siteTimeZone: string, now = new Date()): string {
  const { timeZone, day, time } = sentMoment(reminder.sentAt, siteTimeZone);
  const today = siteToday(timeZone, now);
  const when = day === today ? "aujourd’hui" : dayAfter(day) === today ? "hier" : `le ${formatSiteDate(day)}`;
  const subject = reminder.kind === "overdue" ? "le paiement du" : "la fin d’abonnement du";
  return `Rappel envoyé par ${sender(reminder)} ${when} à ${time} pour ${subject} ${formatSiteDate(reminder.subjectDate)}. Vous pouvez continuer.`;
}

export function reminderLine(reminder: Reminder, siteTimeZone: string) {
  const { day, time } = sentMoment(reminder.sentAt, siteTimeZone);
  const subject = reminder.kind === "overdue" ? "Paiement du" : "Fin d’abonnement le";
  const language = messageLanguages.find(({ key }) => key === reminder.language)?.label;
  return {
    id: reminder.id,
    title: kindLabels[reminder.kind],
    details: `${subject} ${formatSiteDate(reminder.subjectDate)} · ${language}`,
    confirmation: `Envoi confirmé par ${sender(reminder)} le ${formatSiteDate(day)} à ${time}`,
  };
}
