import { createHash } from 'node:crypto';

const DATE_RE = /^(\d{4})-(\d{2})-(\d{2})$/;

function parseCalendarDate(value: string): { year: number; month: number; day: number } {
  const match = DATE_RE.exec(value);
  if (!match) throw new Error(`Invalid calendar date: ${value}`);
  const year = Number(match[1]);
  const month = Number(match[2]);
  const day = Number(match[3]);
  const check = new Date(Date.UTC(year, month - 1, day));
  if (
    check.getUTCFullYear() !== year
    || check.getUTCMonth() !== month - 1
    || check.getUTCDate() !== day
  ) {
    throw new Error(`Invalid calendar date: ${value}`);
  }
  return { year, month, day };
}

function formatCalendarDate(year: number, month: number, day: number): string {
  return `${String(year).padStart(4, '0')}-${String(month).padStart(2, '0')}-${String(day).padStart(2, '0')}`;
}

function daysInMonth(year: number, month: number): number {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function addCalendarMonths(dateStr: string, months: number): string {
  const { year, month, day } = parseCalendarDate(dateStr);
  const zeroMonth = month - 1 + months;
  const targetYear = year + Math.floor(zeroMonth / 12);
  const targetMonth = ((zeroMonth % 12) + 12) % 12 + 1;
  const targetDay = Math.min(day, daysInMonth(targetYear, targetMonth));
  return formatCalendarDate(targetYear, targetMonth, targetDay);
}

export function addCalendarDays(dateStr: string, days: number): string {
  const { year, month, day } = parseCalendarDate(dateStr);
  const utc = Date.UTC(year, month - 1, day + days);
  const date = new Date(utc);
  return formatCalendarDate(date.getUTCFullYear(), date.getUTCMonth() + 1, date.getUTCDate());
}

export function diffCalendarDays(fromDate: string, toDate: string): number {
  const from = parseCalendarDate(fromDate);
  const to = parseCalendarDate(toDate);
  const ms = Date.UTC(to.year, to.month - 1, to.day) - Date.UTC(from.year, from.month - 1, from.day);
  return Math.round(ms / 86_400_000);
}

export type PaymentStartBasis = 'previous_end' | 'payment_date';

export function computePaymentPeriod(
  currentEndsOn: string | null,
  paidOn: string,
  durationMonths: number,
): { periodStartsOn: string; newEndsOn: string; startedFrom: PaymentStartBasis } {
  parseCalendarDate(paidOn);
  if (!Number.isInteger(durationMonths) || durationMonths < 1 || durationMonths > 60) {
    throw new Error('Duration months must be between 1 and 60');
  }
  const stillRunning = currentEndsOn !== null && paidOn <= currentEndsOn;
  const periodStartsOn = stillRunning ? currentEndsOn : paidOn;
  const startedFrom: PaymentStartBasis = stillRunning ? 'previous_end' : 'payment_date';
  return {
    periodStartsOn,
    newEndsOn: addCalendarMonths(periodStartsOn, durationMonths),
    startedFrom,
  };
}

export function inferPaymentDuration(
  periodStartsOn: string,
  newEndsOn: string,
): { durationMonths: number; durationDays: number } {
  const days = diffCalendarDays(periodStartsOn, newEndsOn);
  if (days <= 0) throw new Error('New end date must be after period start date');
  for (let months = 1; months <= 60; months += 1) {
    if (addCalendarMonths(periodStartsOn, months) === newEndsOn) {
      return { durationMonths: months, durationDays: 0 };
    }
  }
  if (days > 3660) throw new Error('Payment duration exceeds maximum allowed days');
  return { durationMonths: 0, durationDays: days };
}

export type SubscriptionTimelineEvent =
  | {
      kind: 'payment';
      id: string;
      at: string;
      paidOn: string;
      durationMonths: number;
      durationDays: number;
      startedFrom: PaymentStartBasis;
    }
  | {
      kind: 'extension';
      id: string;
      at: string;
      days: number;
    };

function compareEvents(a: SubscriptionTimelineEvent, b: SubscriptionTimelineEvent): number {
  const timeDiff = Date.parse(a.at) - Date.parse(b.at);
  if (timeDiff !== 0) return timeDiff;
  if (a.kind !== b.kind) return a.kind === 'payment' ? -1 : 1;
  return a.id.localeCompare(b.id);
}

export function hasLaterTimelineEvents(
  target: { id: string; at: string },
  events: readonly SubscriptionTimelineEvent[],
): boolean {
  const targetTime = Date.parse(target.at);
  return events.some((event) => {
    if (event.kind === 'payment' && event.id === target.id) return false;
    const eventTime = Date.parse(event.at);
    if (eventTime > targetTime) return true;
    if (eventTime < targetTime) return false;
    if (event.kind === 'extension') return true;
    return event.id.localeCompare(target.id) > 0;
  });
}

export function recalculateSubscriptionEnd(input: {
  baseEndsOn: string | null;
  events: readonly SubscriptionTimelineEvent[];
}): string | null {
  const ordered = [...input.events].sort(compareEvents);
  let currentEnd = input.baseEndsOn;
  for (const event of ordered) {
    if (event.kind === 'payment') {
      const start = event.startedFrom === 'payment_date' || currentEnd === null
        ? event.paidOn
        : currentEnd;
      currentEnd = event.durationMonths > 0
        ? addCalendarMonths(start, event.durationMonths)
        : addCalendarDays(start, event.durationDays);
    } else if (currentEnd !== null) {
      currentEnd = addCalendarDays(currentEnd, event.days);
    }
  }
  return currentEnd;
}

export function timelineVersionFor(
  baseEndsOn: string | null,
  events: readonly SubscriptionTimelineEvent[],
): string {
  const ordered = [...events].sort(compareEvents);
  const payload = JSON.stringify({
    baseEndsOn,
    events: ordered.map((e) => (
      e.kind === 'payment'
        ? [e.kind, e.id, e.at, e.paidOn, e.durationMonths, e.durationDays, e.startedFrom]
        : [e.kind, e.id, e.at, e.days]
    )),
  });
  return createHash('sha256').update(payload).digest('hex').slice(0, 24);
}
