import { formatMad, formatSiteDate } from "../../../lib/format.ts";

export const SUBSCRIPTION_PATH = "/dashboard/subscription";

export type OwnerSubscriptionState = "trial" | "active" | "ending_soon" | "expired" | "scheduled";
export type OwnerSubscriptionReminderKind = "ending_soon" | "expired";

export interface OwnerSubscription {
  readonly id: string;
  readonly planName: string;
  readonly priceMinor: number | null;
  readonly durationMonths: number | null;
  readonly memberLimit: number | null;
  readonly membersUsed: number;
  readonly state: OwnerSubscriptionState;
  readonly trial: boolean;
  readonly startsAt: string;
  readonly endsAt: string | null;
  readonly timezone: string;
  readonly localToday: string;
  readonly endsOn: string | null;
  readonly daysRemaining: number | null;
  readonly reminderKind: OwnerSubscriptionReminderKind | null;
}

export interface OwnerSubscriptionResponse {
  readonly subscription: OwnerSubscription | null;
}

const STATES: ReadonlySet<string> = new Set(["trial", "active", "ending_soon", "expired", "scheduled"]);
const REMINDER_KINDS: ReadonlySet<string> = new Set(["ending_soon", "expired"]);
const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}

function requiredString(value: unknown, label: string): string {
  if (typeof value !== "string" || value.trim().length === 0) throw new Error(`Invalid ${label}`);
  return value;
}

function nullableInt(value: unknown, label: string): number | null {
  if (value === null) return null;
  if (typeof value !== "number" || !Number.isInteger(value)) throw new Error(`Invalid ${label}`);
  return value;
}

function nullableDate(value: unknown, label: string): string | null {
  if (value === null) return null;
  if (typeof value !== "string" || !ISO_DATE.test(value)) throw new Error(`Invalid ${label}`);
  return value;
}

export function ownerSubscription(raw: unknown): OwnerSubscription {
  if (!isRecord(raw)) throw new Error("Invalid subscription payload");
  const state = requiredString(raw.state, "state");
  if (!STATES.has(state)) throw new Error("Invalid subscription state");
  const reminderKind = raw.reminderKind === null ? null : requiredString(raw.reminderKind, "reminderKind");
  if (reminderKind !== null && !REMINDER_KINDS.has(reminderKind)) throw new Error("Invalid reminderKind");
  if (typeof raw.trial !== "boolean") throw new Error("Invalid trial");
  if (typeof raw.membersUsed !== "number" || !Number.isInteger(raw.membersUsed) || raw.membersUsed < 0) {
    throw new Error("Invalid membersUsed");
  }
  const localToday = requiredString(raw.localToday, "localToday");
  if (!ISO_DATE.test(localToday)) throw new Error("Invalid localToday");

  return {
    id: requiredString(raw.id, "id"),
    planName: requiredString(raw.planName, "planName"),
    priceMinor: nullableInt(raw.priceMinor, "priceMinor"),
    durationMonths: nullableInt(raw.durationMonths, "durationMonths"),
    memberLimit: nullableInt(raw.memberLimit, "memberLimit"),
    membersUsed: raw.membersUsed,
    state: state as OwnerSubscriptionState,
    trial: raw.trial,
    startsAt: requiredString(raw.startsAt, "startsAt"),
    endsAt: raw.endsAt === null ? null : requiredString(raw.endsAt, "endsAt"),
    timezone: requiredString(raw.timezone, "timezone"),
    localToday,
    endsOn: nullableDate(raw.endsOn, "endsOn"),
    daysRemaining: nullableInt(raw.daysRemaining, "daysRemaining"),
    reminderKind: reminderKind as OwnerSubscriptionReminderKind | null,
  };
}

export function ownerSubscriptionResponse(raw: unknown): OwnerSubscriptionResponse {
  if (!isRecord(raw) || !("subscription" in raw)) throw new Error("Invalid subscription response");
  return {
    subscription: raw.subscription === null ? null : ownerSubscription(raw.subscription),
  };
}

export function subscriptionHref(organizationId: string): string {
  return `${SUBSCRIPTION_PATH}?organization=${encodeURIComponent(organizationId)}`;
}

export function subscriptionStatePresentation(state: OwnerSubscriptionState): {
  label: string;
  tone: "positive" | "caution" | "critical" | "neutral";
} {
  switch (state) {
    case "active":
      return { label: "Actif", tone: "positive" };
    case "trial":
      return { label: "Essai", tone: "neutral" };
    case "ending_soon":
      return { label: "Expire bientôt", tone: "caution" };
    case "expired":
      return { label: "Expiré", tone: "critical" };
    case "scheduled":
      return { label: "Planifié", tone: "neutral" };
  }
}

export function formatSubscriptionPrice(priceMinor: number | null, durationMonths: number | null): string {
  if (priceMinor === null) return "Non renseigné";
  if (priceMinor === 0) return "Gratuit";
  const amount = formatMad(String(priceMinor));
  if (!durationMonths) return amount;
  return durationMonths === 1 ? `${amount} / mois` : `${amount} / ${durationMonths} mois`;
}

export interface SubscriptionReminderCopy {
  readonly kind: OwnerSubscriptionReminderKind;
  readonly title: string;
  readonly body: string;
}

export function subscriptionReminderCopy(subscription: OwnerSubscription | null): SubscriptionReminderCopy | null {
  if (subscription?.trial && subscription.endsOn && (subscription.state === "trial" || subscription.state === "expired")) {
    const expired = subscription.state === "expired";
    const days = subscription.daysRemaining;
    const usage = subscription.memberLimit === null ? `${subscription.membersUsed}` : `${subscription.membersUsed} / ${subscription.memberLimit}`;
    return {
      kind: expired ? "expired" : "ending_soon",
      title: expired ? "Votre essai est terminé" : days === 0 ? "Votre essai se termine aujourd’hui"
        : days === null ? "Votre essai GymTrack" : `Essai · ${days} ${days === 1 ? "jour restant" : "jours restants"}`,
      body: `Membres : ${usage}. Fin de l’essai le ${formatSiteDate(subscription.endsOn)}. ${expired ? "Votre accès reste ouvert. Contactez GymTrack pour renouveler." : ""}`,
    };
  }
  if (!subscription || subscription.reminderKind === null || subscription.trial || subscription.endsAt === null) {
    return null;
  }
  const formattedEnd = subscription.endsOn ? formatSiteDate(subscription.endsOn) : "";

  if (subscription.reminderKind === "expired") {
    return {
      kind: "expired",
      title: "Votre abonnement GymTrack est expiré",
      body: formattedEnd
        ? `Votre formule ${subscription.planName} s’est terminée le ${formattedEnd}. Votre salle continue de fonctionner normalement. Contactez l’équipe GymTrack pour renouveler votre abonnement.`
        : `Votre formule ${subscription.planName} est expirée. Votre salle continue de fonctionner normalement. Contactez l’équipe GymTrack pour renouveler votre abonnement.`,
    };
  }

  const days = subscription.daysRemaining;
  const timing = days === null
    ? "arrive bientôt à échéance"
    : days <= 0
      ? "expire aujourd’hui"
      : days === 1
        ? "expire demain"
        : `expire dans ${days} jours`;

  return {
    kind: "ending_soon",
    title: `Votre abonnement ${timing}`,
    body: formattedEnd
      ? `Votre formule ${subscription.planName} se termine le ${formattedEnd}. Contactez l’équipe GymTrack pour la renouveler à temps.`
      : `Votre formule ${subscription.planName} arrive bientôt à échéance. Contactez l’équipe GymTrack pour la renouveler à temps.`,
  };
}

export interface KeyValueStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function dismissalStorageKey(organizationId: string): string {
  return `gymtrack-subscription-reminder-dismissed:${organizationId.toLowerCase()}`;
}

function dismissalToken(subscription: OwnerSubscription): string {
  return `${subscription.id}:${subscription.endsOn ?? "none"}:${subscription.reminderKind ?? "none"}:${subscription.localToday}`;
}

export function isReminderDismissedForDay(
  subscription: OwnerSubscription,
  organizationId: string,
  storage: KeyValueStorage | null,
): boolean {
  if (!storage || subscription.reminderKind === null) return false;
  try {
    return storage.getItem(dismissalStorageKey(organizationId)) === dismissalToken(subscription);
  } catch {
    return false;
  }
}

export function dismissReminderForDay(
  subscription: OwnerSubscription,
  organizationId: string,
  storage: KeyValueStorage | null,
): void {
  if (!storage || subscription.reminderKind === null) return;
  try {
    storage.setItem(dismissalStorageKey(organizationId), dismissalToken(subscription));
  } catch {
  }
}
