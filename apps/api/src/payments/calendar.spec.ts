import { describe, expect, it } from 'vitest';
import { addCalendarDays, calendarAnniversary, casablancaMidnight, siteDate, timeZoneOffsetMs } from './calendar.js';
import {
  createPayment,
  createPeriod,
  financialQuery,
  idempotencyKey,
  moneyMinor,
} from './validation.js';

describe('calendar anniversary coverage', () => {
  it('preserves January 31 across clipped February, including leap years', () => {
    expect(calendarAnniversary('2027-01-31', 1)).toBe('2027-02-28');
    expect(calendarAnniversary('2027-01-31', 2)).toBe('2027-03-31');
    expect(calendarAnniversary('2028-01-31', 1)).toBe('2028-02-29');
    expect(calendarAnniversary('2028-01-31', 2)).toBe('2028-03-31');
    expect(calendarAnniversary('2028-02-29', 12)).toBe('2029-02-28');
    expect(calendarAnniversary('2028-02-29', 48)).toBe('2032-02-29');
  });
  it('handles 3/12 months, the Gregorian century rule and supported year limits', () => {
    expect(calendarAnniversary('2027-11-30', 3)).toBe('2028-02-29');
    expect(calendarAnniversary('2027-01-31', 12)).toBe('2028-01-31');
    expect(calendarAnniversary('2099-12-31', 2)).toBe('2100-02-28');
    expect(calendarAnniversary('0099-12-31', 2)).toBe('0100-02-28');
    expect(() => calendarAnniversary('9999-12-31', 1)).toThrow();
    expect(() => calendarAnniversary('2027-01-31', -1)).toThrow();
  });
  it('converts exclusive boundaries to inclusive end dates independently of DST', () => {
    expect(addCalendarDays('2028-03-01', -1)).toBe('2028-02-29');
    expect(addCalendarDays('2027-02-28', -1)).toBe('2027-02-27');
    const instant = new Date('2026-10-17T00:30:00Z');
    expect(siteDate(instant, 'Pacific/Honolulu')).toBe('2026-10-16');
    expect(siteDate(instant, 'Pacific/Kiritimati')).toBe('2026-10-17');
  });
});

describe('site-local dates', () => {
  it('reads the Casablanca day at 23:30 and 00:30 and keeps earlier offsets', () => {
    expect(siteDate(new Date('2026-12-31T23:30:00Z'), 'Africa/Casablanca')).toBe('2026-12-31');
    expect(siteDate(new Date('2027-01-01T00:30:00Z'), 'Africa/Casablanca')).toBe('2027-01-01');
    expect(siteDate(new Date('2026-07-01T23:30:00Z'), 'Africa/Casablanca')).toBe('2026-07-02');
    expect(siteDate(new Date('2026-12-31T23:30:00Z'), 'Europe/Paris')).toBe('2027-01-01');
  });

  it('maps Casablanca midnights across DST and Ramadan offset changes', () => {
    expect(casablancaMidnight('2025-03-15').toISOString()).toBe('2025-03-15T00:00:00.000Z');
    expect(casablancaMidnight('2025-07-15').toISOString()).toBe('2025-07-14T23:00:00.000Z');
    expect(timeZoneOffsetMs(new Date('2025-03-15T12:00:00Z'), 'Africa/Casablanca')).toBe(0);
    expect(timeZoneOffsetMs(new Date('2025-07-15T12:00:00Z'), 'Africa/Casablanca')).toBe(3_600_000);
    for (const day of [
      '2025-03-01', '2025-03-15', '2025-03-31', '2025-04-10', '2025-07-15',
      '2026-02-20', '2026-03-10', '2027-01-01',
    ]) {
      expect(siteDate(casablancaMidnight(day), 'Africa/Casablanca')).toBe(day);
    }
  });
});

describe('financial command validation', () => {
  const periodId = '00000000-0000-4000-8000-000000000070';
  it('keeps integer money exact up to PostgreSQL bigint, rejects numeric JSON and fractions', () => {
    expect(moneyMinor('9223372036854775807')).toBe('9223372036854775807');
    for (const value of [
      9223372036854775807n,
      25000,
      '01',
      '0',
      '-1',
      '1.00',
      '9223372036854775808',
    ]) {
      expect(() => moneyMinor(value)).toThrow();
    }
  });
  it('rejects competing ownership, duplicate filters and unsupported payment methods', () => {
    const input = {
      periodId,
      amountMinor: '25000',
      currency: 'MAD',
      method: 'cash',
    };
    expect(createPayment(input).receivedAt).toBeNull();
    expect(() =>
      createPayment({ ...input, organizationId: periodId }),
    ).toThrow();
    expect(() => createPayment({ ...input, method: 'card' })).toThrow();
    expect(() =>
      createPayment({ ...input, receivedAt: '2026-02-30T12:00:00.000Z' }),
    ).toThrow();
    expect(() =>
      financialQuery(new URLSearchParams('state=paid&state=unpaid')),
    ).toThrow();
    expect(() =>
      financialQuery({ dateFrom: '2026-10-20', dateTo: '2026-10-01' }),
    ).toThrow();
    expect(() =>
      createPeriod({ membershipId: periodId, periodIndex: 0.5 }),
    ).toThrow();
    expect(() =>
      idempotencyKey(['abcdefghijklmnop', 'abcdefghijklmnop']),
    ).toThrow();
  });
});
