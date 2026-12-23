import { describe, expect, it, vi } from 'vitest';

import { addDays, boundaries, localDate, modelBuckets, modelOracle, monthStart, weekStart } from './dashboard-calendar.js';
import { assessSiteClocks, seedTinyPayments, waitForSafeLocalTime, type FixtureEvent, type SiteClock } from './perf-seed.js';
import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const casablanca = 'Africa/Casablanca';

describe('site-local reporting boundaries', () => {
  it('uses the site-local date, not the UTC date', () => {
    expect(localDate(new Date('2026-12-31T23:30:00Z'), 'Europe/Paris')).toBe('2027-01-01');
    expect(localDate(new Date('2026-12-31T23:30:00Z'), casablanca)).toBe('2026-12-31');
    expect(localDate(new Date('2026-12-31T23:30:00Z'), 'UTC')).toBe('2026-12-31');
    expect(localDate(new Date('2027-01-01T00:30:00Z'), 'America/Los_Angeles')).toBe('2026-12-31');
  });

  it('keeps the earlier Morocco offsets and stays at UTC from 20 September 2026', () => {
    expect(localDate(new Date('2026-02-14T23:30:00Z'), casablanca)).toBe('2026-02-15');
    expect(localDate(new Date('2026-02-15T23:30:00Z'), casablanca)).toBe('2026-02-15');
    expect(localDate(new Date('2026-07-01T23:30:00Z'), casablanca)).toBe('2026-07-02');
    expect(localDate(new Date('2026-11-30T23:10:00Z'), casablanca)).toBe('2026-11-30');
    expect(localDate(new Date('2027-07-01T23:30:00Z'), casablanca)).toBe('2027-07-01');
  });

  it('moves the day, week and month at Casablanca midnight, not an hour earlier', () => {
    expect(boundaries(new Date('2026-12-13T23:30:00Z'), casablanca)).toEqual({ today: '2026-12-13', week: '2026-12-07', month: '2026-12-01' });
    expect(boundaries(new Date('2026-12-14T00:30:00Z'), casablanca)).toEqual({ today: '2026-12-14', week: '2026-12-14', month: '2026-12-01' });
    expect(boundaries(new Date('2026-11-30T23:30:00Z'), casablanca)).toEqual({ today: '2026-11-30', week: '2026-11-30', month: '2026-11-01' });
    expect(boundaries(new Date('2026-12-01T00:30:00Z'), casablanca)).toEqual({ today: '2026-12-01', week: '2026-11-30', month: '2026-12-01' });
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
    expect(boundaries(new Date('2026-12-31T23:30:00Z'), casablanca)).toEqual({ today: '2026-12-31', week: '2026-12-28', month: '2026-12-01' });
    expect(boundaries(new Date('2027-01-01T00:30:00Z'), casablanca)).toEqual({ today: '2027-01-01', week: '2026-12-28', month: '2027-01-01' });
    expect(boundaries(new Date('2026-12-31T23:30:00Z'), 'Europe/Paris')).toEqual({ today: '2027-01-01', week: '2026-12-28', month: '2027-01-01' });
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

describe('site clock safety before seeding', () => {
  const noon = { since_midnight: 43_200, until_midnight: 43_200 };
  const site = (timezone: string, at: string, local_date: string, margins = noon): SiteClock => ({ timezone, at: new Date(at), local_date, ...margins });
  const fakeAdmin = (sites: SiteClock[]) => {
    const begin = vi.fn();
    const admin = Object.assign(vi.fn(async () => sites), { begin });
    return { admin: admin as unknown as CustomerPostgresHarness['admin'], begin, reads: admin };
  };

  it('accepts matching PostgreSQL and Node dates in every site time zone', () => {
    expect(assessSiteClocks([
      site(casablanca, '2026-12-15T10:00:00Z', '2026-12-15'),
      site('Asia/Tokyo', '2026-12-15T10:00:00Z', '2026-12-15'),
    ])).toEqual({ safe: true });
  });

  it('refuses when the databases disagree on the Casablanca offset and names both dates', () => {
    const verdict = assessSiteClocks([site(casablanca, '2026-12-15T23:30:00Z', '2026-12-16', { since_midnight: 84_600, until_midnight: 1_800 })]);
    expect(verdict.safe).toBe(false);
    expect(verdict.safe ? '' : verdict.reason).toContain('Africa/Casablanca: PostgreSQL 2026-12-16, Node 2026-12-15');
    expect(verdict.safe ? undefined : verdict.retryInSeconds).toBeUndefined();
  });

  it('follows both Ramadan transitions in the Node data', () => {
    expect(assessSiteClocks([site(casablanca, '2026-02-14T23:30:00Z', '2026-02-15', { since_midnight: 1_800, until_midnight: 84_600 })]))
      .toEqual({ safe: true });
    expect(assessSiteClocks([site(casablanca, '2026-02-15T23:30:00Z', '2026-02-16')]).safe).toBe(false);
    expect(assessSiteClocks([site(casablanca, '2026-02-15T23:50:00Z', '2026-02-15', { since_midnight: 85_800, until_midnight: 600 })]).safe).toBe(false);
    expect(assessSiteClocks([site(casablanca, '2026-03-22T12:00:00Z', '2026-03-22')])).toEqual({ safe: true });
  });

  it('keeps the margins before and after site-local midnight', () => {
    const at = '2026-12-15T10:00:00Z';
    expect(assessSiteClocks([site(casablanca, at, '2026-12-15', { since_midnight: 43_200, until_midnight: 899 })]))
      .toEqual({ safe: false, reason: expect.stringContaining('midnight is 899 s away') });
    expect(assessSiteClocks([site(casablanca, at, '2026-12-15', { since_midnight: 43_200, until_midnight: 900 })])).toEqual({ safe: true });
    expect(assessSiteClocks([site(casablanca, at, '2026-12-15', { since_midnight: 299, until_midnight: 43_200 })]))
      .toMatchObject({ safe: false, retryInSeconds: 1 });
    expect(assessSiteClocks([site(casablanca, at, '2026-12-15', { since_midnight: 300, until_midnight: 43_200 })])).toEqual({ safe: true });
  });

  it('refuses when any one of several site time zones is unsafe', () => {
    expect(assessSiteClocks([
      site(casablanca, '2026-12-15T10:00:00Z', '2026-12-15'),
      site('Asia/Tokyo', '2026-12-15T10:00:00Z', '2026-12-15', { since_midnight: 68_400, until_midnight: 600 }),
    ])).toMatchObject({ safe: false });
    expect(assessSiteClocks([])).toEqual({ safe: true });
  });

  it('accepts a PostgreSQL/Node offset difference while the site-local dates agree', () => {
    expect(assessSiteClocks([site(casablanca, '2026-12-15T12:00:00Z', '2026-12-15')])).toEqual({ safe: true });
  });

  it('stops the benchmark seeding path before any write when the dates disagree', async () => {
    const { admin, begin } = fakeAdmin([site(casablanca, '2026-12-15T23:20:00Z', '2026-12-16', { since_midnight: 84_000, until_midnight: 2_400 })]);
    await expect(seedTinyPayments(admin, new Date('2026-12-15T12:00:00Z'))).rejects.toThrow(/PostgreSQL 2026-12-16, Node 2026-12-15/);
    expect(begin).not.toHaveBeenCalled();
  });

  it('waits once for the after-midnight margin, then seeds only after a fresh check', async () => {
    const clocks = [site(casablanca, '2026-12-16T00:02:00Z', '2026-12-16', { since_midnight: 120, until_midnight: 86_280 })];
    const { admin, reads } = fakeAdmin(clocks);
    const sleep = vi.fn(async () => { clocks[0] = site(casablanca, '2026-12-16T00:06:00Z', '2026-12-16', { since_midnight: 360, until_midnight: 86_040 }); });
    await waitForSafeLocalTime(admin, sleep);
    expect(sleep).toHaveBeenCalledExactlyOnceWith(180_500);
    expect(reads).toHaveBeenCalledTimes(2);
    const stuck = fakeAdmin([site(casablanca, '2026-12-16T00:02:00Z', '2026-12-16', { since_midnight: 120, until_midnight: 86_280 })]);
    await expect(waitForSafeLocalTime(stuck.admin, async () => undefined)).rejects.toThrow(/after site-local midnight/);
  });
});
