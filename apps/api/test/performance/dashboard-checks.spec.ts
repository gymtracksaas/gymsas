import { describe, expect, it } from 'vitest';

import { attemptCountFailures, cellCountFailures, lifecycleCountFailures, recoveryFailures, type RecoveryObservation, type RecoveryVerification } from './dashboard-checks.js';

const observation: RecoveryObservation = {
  actor: 'owner', verdict: 'complete', digest: 'abc', unexpected_reports: 0, sections_degraded: [], section_failures: [],
};
const verified: RecoveryVerification = { checked: true, mismatches: [], foreign_identifiers: [] };

function check(overrides: { observation?: Partial<RecoveryObservation>; verification?: Partial<RecoveryVerification>; reference?: string | undefined; denied?: boolean }) {
  return recoveryFailures({
    label: 'owner',
    denied: overrides.denied ?? false,
    observation: { ...observation, ...overrides.observation },
    verification: { ...verified, ...overrides.verification },
    reference: 'reference' in overrides ? overrides.reference : 'abc',
  });
}

describe('recovery validation', () => {
  it('accepts a complete, verified recovery that matches its reference', () => {
    expect(check({})).toEqual([]);
  });

  it('rejects a complete response whose totals differ from the oracle', () => {
    expect(check({ verification: { mismatches: ['organization.month: expected 1/2/0/0 got 9/9/0/0'] } })).toEqual(['owner: organization.month: expected 1/2/0/0 got 9/9/0/0']);
  });

  it('rejects a digest that differs from the validated reference', () => {
    expect(check({ observation: { digest: 'zzz' } })).toEqual(['owner: digest differs from the validated reference']);
  });

  it('rejects a recovery without a validated reference', () => {
    expect(check({ reference: undefined })).toEqual(['owner: no validated reference digest']);
  });

  it('rejects foreign-tenant identifiers', () => {
    expect(check({ verification: { foreign_identifiers: ['x', 'y'] } })).toEqual(['owner: 2 foreign identifiers']);
  });

  it('rejects unexpected error reports', () => {
    expect(check({ observation: { unexpected_reports: 2 } })).toEqual(['owner: 2 unexpected error reports']);
  });

  it('rejects degraded recoveries and incomplete verdicts', () => {
    expect(check({ observation: { sections_degraded: ['summary'], verdict: 'partial' } })).toEqual(['owner: verdict partial', 'owner: degraded recovery']);
    expect(check({ observation: { section_failures: [{ section: 'summary', operation: 'dashboard_cash_summary', category: 'statement_timeout' }] } })).toEqual(['owner: degraded recovery']);
  });

  it('rejects an unverified recovery', () => {
    expect(check({ verification: { checked: false } })).toEqual(['owner: recovery result was not verified']);
  });

  it('lets a denied actor recover only with the exact denial and no data', () => {
    expect(check({ denied: true, observation: { verdict: 'expected_denial' }, reference: undefined })).toEqual([]);
    expect(check({ denied: true, observation: { verdict: 'data_exposed' }, reference: undefined })).toEqual(['owner: verdict data_exposed']);
  });

  it('reports a failed restricted recovery after a successful owner recovery', () => {
    const owner = check({});
    const restricted = recoveryFailures({
      label: 'site_restricted_summary_role',
      denied: false,
      observation: { ...observation, actor: 'site_restricted_summary_role', digest: 'other' },
      verification: verified,
      reference: 'abc',
    });
    expect([...owner, ...restricted]).toEqual(['site_restricted_summary_role: digest differs from the validated reference']);
  });
});

describe('measurement counts', () => {
  it('rejects zero or mismatched attempts and non-positive expectations', () => {
    expect(attemptCountFailures('cell', 8, 8)).toEqual([]);
    expect(attemptCountFailures('cell', 8, 0)).toEqual(['cell: zero attempts were measured']);
    expect(attemptCountFailures('cell', 8, 7)).toEqual(['cell: expected 8 attempts, measured 7']);
    expect(attemptCountFailures('cell', 0, 0)).toEqual(['cell: expected attempt count 0 is not positive']);
  });

  it('rejects empty or missing ladder cells', () => {
    const options = { levels: [1, 2], rounds: 3, workloads: ['owner'] };
    expect(cellCountFailures([], options)).toEqual([
      'concurrency: expected 2 measurement cells, found 0',
    ]);
    expect(cellCountFailures([{ workload: 'owner', level: 1, rounds: 3, observations: [1, 2, 3] }, { workload: 'owner', level: 2, rounds: 3, observations: [] }], options))
      .toEqual(['concurrency owner x2: zero attempts were measured']);
  });

  it('validates cold and warm sample counts', () => {
    const lifecycle = { cold: [1, 2], warm: { owner: { observations: [1, 2, 3] }, manager: { observations: [] } } };
    expect(lifecycleCountFailures(lifecycle, { actors: 2, warmRuns: 3 })).toEqual(['warm manager: zero attempts were measured']);
  });
});
