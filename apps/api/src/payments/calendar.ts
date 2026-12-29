import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { date } from '../customer-domain/validation/scalars.js';

/** Every boundary is calculated from the original anchor, including February. */
export function calendarAnniversary(anchor: string, months: number): string {
  date(anchor);
  if (!Number.isSafeInteger(months) || months < 0) conflict();
  const source = new Date(`${anchor}T00:00:00.000Z`);
  const target = source.getUTCFullYear() * 12 + source.getUTCMonth() + months;
  const year = Math.floor(target / 12);
  const month = target % 12;
  if (year > 9999) conflict();
  const boundary = new Date(0);
  boundary.setUTCFullYear(year, month + 1, 0);
  const day = Math.min(source.getUTCDate(), boundary.getUTCDate());
  boundary.setUTCFullYear(year, month, day);
  return boundary.toISOString().slice(0, 10);
}

export function addCalendarDays(value: string, days: number): string {
  const result = new Date(`${date(value)}T00:00:00.000Z`);
  result.setUTCDate(result.getUTCDate() + days);
  if (result.getUTCFullYear() < 1 || result.getUTCFullYear() > 9999) conflict();
  return result.toISOString().slice(0, 10);
}

export function siteDate(instant: Date, timezone: string): string {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((p) => p.type === type)?.value;
  return `${part('year')}-${part('month')}-${part('day')}`;
}

const instantParts = new Map<string, Intl.DateTimeFormat>();

function wallClock(instant: Date, timezone: string) {
  let formatter = instantParts.get(timezone);
  if (!formatter) {
    formatter = new Intl.DateTimeFormat('en-US', {
      timeZone: timezone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    instantParts.set(timezone, formatter);
  }
  const parts = formatter.formatToParts(instant);
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    Number(parts.find((p) => p.type === type)?.value);
  const wall = new Date(0);
  wall.setUTCFullYear(part('year'), part('month') - 1, part('day'));
  wall.setUTCHours(part('hour'), part('minute'), part('second'), 0);
  return wall.getTime();
}

export function timeZoneOffsetMs(instant: Date, timezone: string): number {
  const truncated = Math.floor(instant.getTime() / 1000) * 1000;
  return wallClock(new Date(truncated), timezone) - truncated;
}

export function siteMidnight(value: string, timezone: string): Date {
  const validated = date(value);
  const [year, month, day] = validated.split('-').map(Number) as [number, number, number];
  const target = new Date(0);
  target.setUTCFullYear(year, month - 1, day);
  target.setUTCHours(0, 0, 0, 0);
  let instant = target.getTime();
  for (let attempt = 0; attempt < 4; attempt += 1) {
    const next = target.getTime() - timeZoneOffsetMs(new Date(instant), timezone);
    if (next === instant) return new Date(instant);
    instant = next;
  }
  return new Date(instant);
}

export function casablancaMidnight(value: string): Date {
  return siteMidnight(value, 'Africa/Casablanca');
}

export function conflict(): never {
  throw new CustomerDomainError('BUSINESS_CONFLICT');
}
