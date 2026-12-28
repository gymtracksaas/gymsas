import { sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import type { GymSubscriptionState } from './gym-subscription-reads.js';

export type OwnerSubscriptionReminderKind = 'ending_soon' | 'expired';

export type OwnerSubscription = {
  id: string;
  planName: string;
  priceMinor: number | null;
  durationMonths: number | null;
  memberLimit: number | null;
  membersUsed: number;
  state: GymSubscriptionState;
  trial: boolean;
  startsAt: string;
  endsAt: string | null;
  timezone: string;
  localToday: string;
  endsOn: string | null;
  daysRemaining: number | null;
  reminderKind: OwnerSubscriptionReminderKind | null;
};

export type OwnerSubscriptionRead = {
  subscription: OwnerSubscription | null;
  needsReminderSync: boolean;
};

type OwnerSubscriptionRow = {
  subscription_id: string;
  plan_name: string;
  price_minor: string | number | null;
  duration_months: number | null;
  member_limit: number | null;
  members_used: number;
  state: GymSubscriptionState;
  is_trial: boolean;
  starts_at: string | Date;
  ends_at: string | Date | null;
  timezone: string;
  local_today: string | Date;
  ends_on: string | Date | null;
  days_remaining: number | null;
  reminder_kind: OwnerSubscriptionReminderKind | null;
  needs_reminder_sync: boolean;
};

function isoDate(value: string | Date): string {
  if (typeof value === 'string') return value.slice(0, 10);
  return value.toISOString().slice(0, 10);
}

function isoInstant(value: string | Date): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function localCalendarDate(instant: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const year = parts.find((p) => p.type === 'year')?.value;
  const month = parts.find((p) => p.type === 'month')?.value;
  const day = parts.find((p) => p.type === 'day')?.value;
  if (!year || !month || !day) throw new Error(`Invalid timezone: ${timezone}`);
  return `${year}-${month}-${day}`;
}

function parseIsoDateUtc(iso: string): number {
  const [year = 0, month = 1, day = 1] = iso.split('-').map(Number);
  return Date.UTC(year, month - 1, day);
}

function calendarDaysBetween(fromIsoDate: string, toIsoDate: string): number {
  return Math.round((parseIsoDateUtc(toIsoDate) - parseIsoDateUtc(fromIsoDate)) / 86_400_000);
}

export function classifyOwnerSubscriptionReminder(input: {
  now: Date;
  startsAt: Date;
  endsAt: Date | null;
  timezone: string;
  isTrial: boolean;
  hasNextSubscription: boolean;
}): {
  localToday: string;
  endsOn: string | null;
  daysRemaining: number | null;
  state: GymSubscriptionState;
  reminderKind: OwnerSubscriptionReminderKind | null;
} {
  const localToday = localCalendarDate(input.now, input.timezone);
  const started = input.startsAt.getTime() <= input.now.getTime();
  const ended = input.endsAt !== null && input.endsAt.getTime() <= input.now.getTime();
  const endsOn = input.endsAt === null ? null : localCalendarDate(input.endsAt, input.timezone);
  const daysRemaining = endsOn === null ? null : calendarDaysBetween(localToday, endsOn);

  let state: GymSubscriptionState;
  if (ended) state = 'expired';
  else if (!started) state = 'scheduled';
  else if (input.isTrial) state = 'trial';
  else if (daysRemaining !== null && daysRemaining <= 5 && !input.hasNextSubscription) state = 'ending_soon';
  else state = 'active';

  let reminderKind: OwnerSubscriptionReminderKind | null = null;
  if (input.endsAt !== null && !input.isTrial && started) {
    if (ended) reminderKind = 'expired';
    else if (daysRemaining !== null && daysRemaining <= 5 && !input.hasNextSubscription) reminderKind = 'ending_soon';
  }

  return { localToday, endsOn, daysRemaining, state, reminderKind };
}

export async function readOwnerSubscription(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<OwnerSubscriptionRead> {
  const [row] = await tx.execute<OwnerSubscriptionRow>(sql`
    SELECT subscription_id, plan_name, price_minor, duration_months, member_limit, members_used,
      state, is_trial, starts_at, ends_at, timezone, local_today, ends_on, days_remaining,
      reminder_kind, needs_reminder_sync
    FROM private.owner_gym_subscription(${organizationId}::uuid)
  `);
  if (!row) return { subscription: null, needsReminderSync: false };
  return {
    subscription: {
      id: row.subscription_id,
      planName: row.plan_name,
      priceMinor: row.price_minor === null ? null : Number(row.price_minor),
      durationMonths: row.duration_months,
      memberLimit: row.member_limit,
      membersUsed: Number(row.members_used),
      state: row.state,
      trial: row.is_trial,
      startsAt: isoInstant(row.starts_at),
      endsAt: row.ends_at === null ? null : isoInstant(row.ends_at),
      timezone: row.timezone,
      localToday: isoDate(row.local_today),
      endsOn: row.ends_on === null ? null : isoDate(row.ends_on),
      daysRemaining: row.days_remaining === null ? null : Number(row.days_remaining),
      reminderKind: row.reminder_kind,
    },
    needsReminderSync: row.needs_reminder_sync === true,
  };
}

export async function syncOwnerSubscriptionReminder(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<number> {
  const [row] = await tx.execute<{ added: number }>(sql`
    SELECT private.sync_owner_subscription_reminder(${organizationId}::uuid) AS added
  `);
  return Number(row?.added ?? 0);
}
