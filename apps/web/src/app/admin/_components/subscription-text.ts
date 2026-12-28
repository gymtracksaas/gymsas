import type { CurrentGymSubscription, GymSubscriptionState } from "../../../lib/api/admin-subscriptions.ts";
import type { AdminBadgeTone } from "./admin-badge-tone.ts";

const price = new Intl.NumberFormat("en-GB", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
const count = new Intl.NumberFormat("en-GB");

export function formatMad(minor: number): string {
  return `${price.format(minor / 100)} MAD`;
}

export function formatMonths(months: number): string {
  return months === 1 ? "1 month" : `${months} months`;
}

export function formatMemberLimit(limit: number | null): string {
  return limit === null ? "No limit" : `${count.format(limit)} members`;
}

export function subscriptionDate(value: string, timeZone: string): string {
  return new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone }).format(new Date(value));
}

export function dateInputValue(value: string | Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat("en-GB", { year: "numeric", month: "2-digit", day: "2-digit", timeZone })
    .formatToParts(new Date(value));
  const part = (type: string) => parts.find((entry) => entry.type === type)?.value ?? "";
  return `${part("year").padStart(4, "0")}-${part("month")}-${part("day")}`;
}

const STATES: Readonly<Record<GymSubscriptionState, { label: string; tone: AdminBadgeTone }>> = {
  trial: { label: "Trial", tone: "caution" },
  active: { label: "Active", tone: "positive" },
  ending_soon: { label: "Ending soon", tone: "caution" },
  expired: { label: "Expired", tone: "critical" },
  scheduled: { label: "Not started", tone: "neutral" },
};

export function subscriptionState(current: Pick<CurrentGymSubscription, "state" | "trial">): { label: string; tone: AdminBadgeTone } {
  return current.trial && current.state === "expired" ? { label: "Trial ended", tone: "critical" } : STATES[current.state];
}
