import { date } from '../customer-domain/validation/scalars.js';
import type { InsuranceSettings } from '../gym-details/gym-details.validation.js';
import { addCalendarDays, calendarAnniversary, conflict } from '../payments/calendar.js';

export function insuranceWindow(kind: InsuranceSettings['kind'], input: {
  paidOn: string; membershipStartsOn: string | null; latestEndsOn?: string | null | undefined;
}): { startsOn: string; endsOn: string | null } {
  const paidOn = date(input.paidOn);
  const membershipStart = input.membershipStartsOn === null ? paidOn : date(input.membershipStartsOn);
  if (input.latestEndsOn === null) conflict();
  const previousEnd = input.latestEndsOn === undefined ? undefined : date(input.latestEndsOn);
  const startsOn = previousEnd !== undefined && previousEnd >= paidOn ? addCalendarDays(previousEnd, 1) : membershipStart;
  if (previousEnd !== undefined && startsOn <= previousEnd) conflict();
  if (kind === 'once') return { startsOn, endsOn: null };
  if (kind === 'calendar') return { startsOn, endsOn: `${startsOn.slice(0, 4)}-12-31` };
  const anniversary = calendarAnniversary(startsOn, 12);
  const endsOn = startsOn.slice(5) === anniversary.slice(5) ? addCalendarDays(anniversary, -1) : anniversary;
  return { startsOn, endsOn };
}
