import { describe, expect, it } from 'vitest';

import { customerFixture } from '../support/customer-postgres-harness.js';
import { profileDistributionFailures, profiles, type DatasetFacts } from './dashboard-dataset.js';
import { fixturePaymentIds, windowedPaymentCount } from './perf-seed.js';

function factsFor(profile: { payments: number; windowShare: number | undefined }, atlas: Partial<DatasetFacts['organizations'][string]>, referenceTime = '2026-12-15T10:00:00Z'): DatasetFacts {
  return {
    reference_time: referenceTime,
    total_payments: 0,
    total_reversals: 0,
    organizations: {
      [customerFixture.atlas]: {
        window_start: '2026-11-30T23:00:00Z', payments: 0, fixture_payments: fixturePaymentIds.length, profile_payments: profile.payments,
        window_payments: 0, profile_window_payments: 0, profile_historical_payments: 0, today_bucket_payments: 0, week_bucket_payments: 0,
        month_bucket_payments: 0, reversals: 0, window_reversals: 0, window_reversals_of_window_receipts: 0,
        window_reversals_of_historical_receipts: 0, ...atlas,
      },
    },
    sites: [],
  };
}

describe('declared dataset profiles', () => {
  it.each([
    ['standard', 2_000],
    ['large', 10_000],
    ['history_heavy', 500],
    ['recent_heavy', 40_000],
  ] as const)('%s declares exactly %i in-window primary-tenant payments', (name, expected) => {
    const profile = profiles[name];
    expect(windowedPaymentCount(profile.payments, Math.round(profile.windowShare * 1000))).toBe(expected);
    const facts = factsFor(profile, { profile_window_payments: expected, profile_historical_payments: profile.payments - expected });
    expect(profileDistributionFailures(name, profile, facts)).toEqual([]);
  });

  it('counts the partial last block of the declared share', () => {
    expect(windowedPaymentCount(10_500, 200)).toBe(2_000 + 199);
    expect(windowedPaymentCount(10_100, 200)).toBe(2_000 + 100);
    expect(windowedPaymentCount(10, 0)).toBe(0);
  });

  it('fails when the dataset drifted from the declared share or size', () => {
    const profile = profiles.large;
    const drifted = factsFor(profile, { profile_window_payments: 9_000, profile_historical_payments: 91_000 });
    expect(profileDistributionFailures('large', profile, drifted)).toEqual(['large: profile payments inside the reporting window is 9000, declared 10000']);
    const short = factsFor(profile, { profile_payments: 99_990, profile_window_payments: 10_000, profile_historical_payments: 89_990 });
    expect(profileDistributionFailures('large', profile, short)).toEqual(['large: primary-tenant profile payments is 99990, declared 100000']);
  });

  it('does not let second-tenant or fixture payments count toward the declared profile', () => {
    const profile = profiles.standard;
    const facts = factsFor(profile, { payments: 10_004, profile_window_payments: 2_000, profile_historical_payments: 8_000 });
    facts.organizations['other-tenant'] = { ...facts.organizations[customerFixture.atlas] as DatasetFacts['organizations'][string], profile_payments: 3, profile_window_payments: 2_000 };
    expect(profileDistributionFailures('standard', profile, facts)).toEqual([]);
    const missing = { ...facts, organizations: {} };
    expect(profileDistributionFailures('standard', profile, missing)).toEqual(['standard: the primary organization is missing from the dataset facts']);
  });

  it('derives the tiny window from the reporting boundaries on the reference date', () => {
    const tiny = profiles.tiny;
    const early = factsFor(tiny, { profile_window_payments: 1, profile_historical_payments: 3 }, '2026-12-05T10:00:00Z');
    expect(profileDistributionFailures('tiny', tiny, early)).toEqual([]);
    const late = factsFor(tiny, { profile_window_payments: 2, profile_historical_payments: 2 }, '2026-12-15T10:00:00Z');
    expect(profileDistributionFailures('tiny', tiny, late)).toEqual([]);
    const wrong = factsFor(tiny, { profile_window_payments: 2, profile_historical_payments: 2 }, '2026-12-05T10:00:00Z');
    expect(profileDistributionFailures('tiny', tiny, wrong)).toEqual(['tiny: profile payments inside the reporting window is 2, declared 1']);
  });

  it('validates fixtures only when the window is not under test', () => {
    const profile = { payments: 10, windowShare: undefined };
    const facts = factsFor(profile, { fixture_payments: 1 });
    expect(profileDistributionFailures('baseline', { members: 0, ...profile }, facts, { checkWindow: false })).toEqual([`baseline: authorization fixture payments is 1, declared ${fixturePaymentIds.length}`]);
  });
});
