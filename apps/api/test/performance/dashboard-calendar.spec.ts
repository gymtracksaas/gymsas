import { describe, expect, it } from 'vitest';

import { addDays, boundaries, localDate, modelBuckets, modelOracle, monthStart, weekStart } from './dashboard-calendar.js';
import type { FixtureEvent } from './perf-seed.js';

const casablanca = 'Africa/Casablanca';

describe('site-local reporting boundaries', () => {
  it('uses the site-local date, not the UTC date', () => {
    expect(localDate(new Date('2026-12-31T23:30:00Z'), casablanca)).toBe('2027-01-01');
    expect(localDate(new Date('2026-12-31T23:30:00Z'), 'UTC')).toBe('2026-12-31');
    expect(localDate(new Date('2027-01-01T00:30:00Z'), 'America/Los_Angeles')).toBe('2026-12-31');
  });

  it('follows the Morocco offset change during Ramadan', () => {
    expect(localDate(new Date('2027-02-07T23:30:00Z'), casablanca)).toBe('2027-02-07');
    expect(localDate(new Date('2027-02-07T23:30:00Z'), casablanca)).not.toBe(localDate(new Date('2027-02-07T23:30:00Z'), 'Europe/Paris'));
    expect(localDate(new Date('2026-11-30T23:10:00Z'), casablanca)).toBe('2026-12-01');
  });

  it('starts weeks on Monday, including across a month boundary', () => {
    expect(weekStart('2026-12-15')).toBe('2026-12-14');
    expect(weekStart('2026-12-14')).toBe('2026-12-14');
    expect(weekStart('2026-12-13')).toBe('2026-12-07');
    expect(weekStart('2026-03-01')).toBe('2026-02-23');
    expect(boundaries(new Date('2026-03-01T10:00:00Z'), casablanca)).toEqual({ today: '2026-03-01', week: '2026-02-23', month: '2026-03-01' });
  });

  it('handles the first day of a month and year', () => {
    expect(monthStart('2027-01-01')).toBe('2027-01-01');
    expect(boundaries(new Date('2026-12-31T23:30:00Z'), casablanca)).toEqual({ today: '2027-01-01', week: '2026-12-28', month: '2027-01-01' });
    expect(addDays('2027-01-01', -1)).toBe('2026-12-31');
    expect(addDays('2026-02-28', 1)).toBe('2026-03-01');
  });

  it('classifies an event day against every boundary', () => {
    const edges = { today: '2026-03-01', week: '2026-02-23', month: '2026-03-01' };
    expect(modelBuckets('2026-03-01', edges)).toEqual({ today: true, week: true, month: true });
    expect(modelBuckets('2026-02-25', edges)).toEqual({ today: false, week: true, month: false });
    expect(modelBuckets('2026-02-22', edges)).toEqual({ today: false, week: false, month: false });
  });
});

describe('fixture event model', () => {
  const siteOne = '00000000-0000-4000-8000-0000000000a1';
  const siteTwo = '00000000-0000-4000-8000-0000000000a2';
  const owner = '00000000-0000-4000-8000-0000000000b1';
  const manager = '00000000-0000-4000-8000-0000000000b2';
  const names = new Map([[siteOne, 'One'], [siteTwo, 'Two']]);
  const event = (key: number, overrides: Partial<FixtureEvent>): FixtureEvent => ({
    key, tier: 'profile', collectedSite: siteOne, periodSite: siteOne, collector: owner, amount: 1000, receivedDaysAgo: 0, ...overrides,
  });
  const now = new Date('2026-03-04T12:00:00Z');

  it('counts net receipts and reversals by their own local day', () => {
    const oracle = modelOracle([
      event(1, { amount: 100 }),
      event(2, { amount: 200, receivedDaysAgo: 40, reversedDaysAgo: 0 }),
      event(3, { amount: 400, receivedDaysAgo: 1 }),
      event(4, { amount: 800, receivedDaysAgo: 3, collector: manager, collectedSite: siteTwo }),
    ], null, now, casablanca, names);
    expect(oracle.organization.today).toEqual({ count: 1, net: 100n, reversedCount: 1, reversedAmount: 200n });
    expect(oracle.organization.week).toEqual({ count: 2, net: 500n, reversedCount: 1, reversedAmount: 200n });
    expect(oracle.organization.month).toEqual({ count: 3, net: 1300n, reversedCount: 1, reversedAmount: 200n });
    expect(oracle.sites.get(siteTwo)?.week).toEqual({ count: 0, net: 0n, reversedCount: 0, reversedAmount: 0n });
    expect(oracle.sites.get(siteTwo)?.month).toEqual({ count: 1, net: 800n, reversedCount: 0, reversedAmount: 0n });
    expect(oracle.groups).toBe(2);
  });

  it('keeps a historical zero-activity group and hides other sites from a restricted actor', () => {
    const oracle = modelOracle([
      event(1, { receivedDaysAgo: 90, collector: manager }),
      event(2, { collectedSite: siteTwo, receivedDaysAgo: 0, collector: owner }),
    ], [siteOne], now, casablanca, names);
    expect(oracle.siteIds).toEqual([siteOne]);
    expect([...oracle.collectors.keys()]).toEqual([manager]);
    expect(oracle.organization.month.count).toBe(0);
    expect(oracle.groups).toBe(1);
  });
});
