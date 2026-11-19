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

export function conflict(): never {
  throw new CustomerDomainError('BUSINESS_CONFLICT');
}
