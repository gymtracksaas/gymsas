import assert from 'node:assert/strict';
import test from 'node:test';

import { compareReports, describeSeries, median, percentile, warmRuns } from '../perf/compare-dashboard-reports.mjs';

const observation = (wall, verdict = 'complete') => ({ verdict, wall_ms: wall, cash_ms: wall / 2, first_section_ms: 10 });

const report = (walls, failedWalls = []) => ({
  dashboard: {
    warm: {
      owner: {
        observations: [...walls.map((wall) => observation(wall)), ...failedWalls.map((wall) => observation(wall, 'unexpected_failure'))],
      },
    },
  },
});

const legacy = (p50, p95, max, failed = 0) => ({
  dashboard: {
    warm: {
      owner: {
        samples: 30,
        incomplete_or_failed: failed,
        wall: { p50_ms: p50, p95_ms: p95, max_ms: max },
        first_section: { p50_ms: 10, p95_ms: 12, max_ms: 14 },
        operations: { dashboard_cash_summary: { p50_ms: p50 / 2, p95_ms: p95 / 2, max_ms: max / 2 } },
      },
    },
  },
});

test('percentiles use nearest rank from individual measurements', () => {
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.5), 5);
  assert.equal(percentile([1, 2, 3, 4, 5, 6, 7, 8, 9, 10], 0.95), 10);
  assert.equal(percentile([], 0.5), null);
  assert.equal(median([3, 1, 2]), 2);
});

test('absolute maximum is the largest observation, not the median of run maxima', () => {
  const series = describeSeries([
    warmRuns(legacy(100, 120, 130), 'owner', 'wall'),
    warmRuns(legacy(100, 125, 800), 'owner', 'wall'),
    warmRuns(legacy(100, 118, 140), 'owner', 'wall'),
  ]);
  assert.equal(series.absolute_max, 800);
  assert.equal(series.median_run_p95, 120);
  assert.equal(series.min_run_p95, 118);
  assert.equal(series.max_run_p95, 125);
  assert.equal(series.pooled_samples, 0);
});

test('pooled percentiles come from individual observations and failures stay separate', () => {
  const series = describeSeries([report([100, 110, 120, 130], [2000]), report([200, 210], [])].map((entry) => warmRuns(entry, 'owner', 'wall')));
  assert.equal(series.attempts, 7);
  assert.equal(series.successful, 6);
  assert.equal(series.failed, 1);
  assert.equal(series.pooled_samples, 6);
  assert.equal(series.pooled_p50, 120);
  assert.equal(series.absolute_max, 210);
  assert.deepEqual(series.failed_latency, { samples: 1, p50: 2000, max: 2000 });
});

test('a change inside the observed run-to-run spread is not reported as beyond noise', () => {
  const base = [legacy(100, 100, 120), legacy(100, 130, 140), legacy(100, 115, 150)];
  const candidate = [legacy(100, 112, 150), legacy(100, 108, 150), legacy(100, 120, 150)];
  const noisy = compareReports(base, candidate, ['owner']).owner.wall;
  assert.equal(noisy.exceeds_observed_noise, false);
  const faster = compareReports(base, [legacy(60, 62, 70), legacy(60, 64, 70), legacy(60, 61, 70)], ['owner']).owner.wall;
  assert.equal(faster.exceeds_observed_noise, true);
  assert.ok(faster.change_pct.p95 < -40);
});

test('failed legacy attempts count against reliability', () => {
  const series = describeSeries([warmRuns(legacy(100, 120, 130, 3), 'owner', 'cash')]);
  assert.equal(series.failed, 3);
  assert.equal(series.successful, 27);
});
