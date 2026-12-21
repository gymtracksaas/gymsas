import { describe, expect, it } from 'vitest';

import { integer, parsePerfConfig } from './perf-config.js';

describe('benchmark configuration', () => {
  it('uses documented defaults', () => {
    const config = parsePerfConfig({});
    expect(config.mode).toBe('acceptance');
    expect(config.ladder.levels).toEqual([1, 2, 4, 8]);
    expect(config.ladder.workloads).toEqual(['owner', 'restricted', 'summary_only', 'single_tenant', 'mixed_tenant']);
    expect(config.scale.warmRuns).toBe(15);
  });

  it.each([
    [{ GYMTRACK_PERF_MODE: 'accept' }, /GYMTRACK_PERF_MODE/],
    [{ GYMTRACK_PERF_PROFILE: 'huge' }, /GYMTRACK_PERF_PROFILE/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '' }, /LADDER_LEVELS/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '1,,2' }, /LADDER_LEVELS/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '0' }, /between 1 and 64/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '-4' }, /must be an integer/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '4x' }, /must be an integer/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '1.5' }, /must be an integer/],
    [{ GYMTRACK_PERF_LADDER_LEVELS: '9999' }, /between 1 and 64/],
    [{ GYMTRACK_PERF_LADDER_ROUNDS: '0' }, /between 1/],
    [{ GYMTRACK_PERF_LADDER_WORKLOADS: '' }, /non-empty/],
    [{ GYMTRACK_PERF_LADDER_WORKLOADS: 'owner,nobody' }, /unknown values: nobody/],
    [{ GYMTRACK_PERF_WARM_RUNS: '0' }, /between 1/],
    [{ GYMTRACK_PERF_WARM_RUNS: 'NaN' }, /must be an integer/],
    [{ GYMTRACK_PERF_CONCURRENCY: '-1' }, /must be an integer/],
  ])('rejects %j', (env, message) => {
    expect(() => parsePerfConfig(env)).toThrow(message);
  });

  it('accepts a valid custom configuration', () => {
    const config = parsePerfConfig({
      GYMTRACK_PERF_MODE: 'stress', GYMTRACK_PERF_PROFILE: 'recent_heavy', GYMTRACK_PERF_LADDER_LEVELS: '1, 8',
      GYMTRACK_PERF_LADDER_WORKLOADS: 'owner,summary_only', GYMTRACK_PERF_WARMUP_RUNS: '0',
    });
    expect(config).toMatchObject({ mode: 'stress', profile: 'recent_heavy', ladder: { levels: [1, 8], workloads: ['owner', 'summary_only'] } });
    expect(config.scale.warmupRuns).toBe(0);
  });

  it('requires a value when there is no default', () => {
    expect(() => integer('X', undefined, undefined)).toThrow('X is required');
  });
});
