import assert from 'node:assert/strict';
import test from 'node:test';

import { compareReports, describeSeries, incompatibilities, median, percentile, statementMismatches, summarize, warmRuns } from '../perf/compare-dashboard-reports.mjs';

const captured = (value, second) => ({ ...value, provenance: { ...value.provenance, generated_at: `2026-12-16T00:00:${String(second).padStart(2, '0')}.000Z`, git_head: 'a'.repeat(40) } });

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

test('the median is conventional for empty, odd and even samples', () => {
  assert.equal(median([]), null);
  assert.equal(median([7]), 7);
  assert.equal(median([100, 300]), 200);
  assert.equal(median([4, 1, 3, 2]), 2.5);
  assert.equal(median([5, 5, 5, 5]), 5);
  assert.equal(percentile([100, 300], 0.5), 100);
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

const reportOf = (walls, extra = {}) => ({ ...report(walls), ...extra });

test('a single run per variant is insufficient evidence, never zero noise', () => {
  const result = compareReports([reportOf([100, 100, 100])], [reportOf([101, 101, 101])], ['owner']).owner.wall;
  assert.equal(result.noise_status, 'insufficient_evidence');
  assert.equal(result.exceeds_observed_noise, null);
  assert.equal(result.observed_noise_pct, null);
  assert.equal(result.base.p95_spread_pct, null);
});

test('two runs per variant are still insufficient', () => {
  const result = compareReports([reportOf([100]), reportOf([102])], [reportOf([101]), reportOf([103])], ['owner']).owner.wall;
  assert.equal(result.noise_status, 'insufficient_evidence');
  assert.equal(result.exceeds_observed_noise, null);
});

test('three comparable runs per variant assess noise from the observed spread', () => {
  const base = [reportOf([100]), reportOf([110]), reportOf([105])];
  const inside = compareReports(base, [reportOf([104]), reportOf([108]), reportOf([106])], ['owner']).owner.wall;
  assert.equal(inside.noise_status, 'assessed');
  assert.equal(inside.exceeds_observed_noise, false);
  assert.ok(inside.observed_noise_pct > 0);
  const outside = compareReports(base, [reportOf([200]), reportOf([205]), reportOf([203])], ['owner']).owner.wall;
  assert.equal(outside.exceeds_observed_noise, true);
});

test('independent captures with identical timings are assessed as zero noise and flag any difference', () => {
  const base = [1, 2, 3].map((second) => captured(reportOf([100]), second));
  const same = compareReports(base, [4, 5, 6].map((second) => captured(reportOf([100]), second)), ['owner']).owner.wall;
  assert.equal(same.noise_status, 'assessed');
  assert.equal(same.base.runs, 3);
  assert.equal(same.observed_noise_pct, 0);
  assert.equal(same.exceeds_observed_noise, false);
  const different = compareReports(base, [4, 5, 6].map((second) => captured(reportOf([101]), second)), ['owner']).owner.wall;
  assert.equal(different.exceeds_observed_noise, true);
});

test('one capture supplied three times is a single run, never assessed noise', () => {
  const once = captured(reportOf([100]), 1);
  const result = summarize([once, once, once], [4, 5, 6].map((second) => captured(reportOf([150]), second)), ['owner'], {
    base: ['/c/a.json', '/c/a.json', '/c/a.json'],
  });
  assert.equal(result.comparable, true);
  assert.deepEqual(result.captures.distinct, { base: 1, candidate: 3 });
  assert.deepEqual(result.captures.duplicates_ignored, ['base[1] duplicates base[0] (same file)', 'base[2] duplicates base[0] (same file)']);
  assert.equal(result.comparison.owner.wall.base.runs, 1);
  assert.equal(result.comparison.owner.wall.noise_status, 'insufficient_evidence');
  assert.equal(result.comparison.owner.wall.exceeds_observed_noise, null);
  assert.ok(result.comparison.owner.wall.change_pct.p95 > 40);
});

test('copies under other filenames and re-serialized captures are duplicates', () => {
  const original = captured(reportOf([100, 120]), 1);
  const reserialized = { ...captured(reportOf([100, 120]), 1), revision: 'relabelled' };
  const result = summarize([original, structuredClone(original), reserialized], [4, 5, 6].map((second) => captured(reportOf([100]), second)), ['owner'], {
    base: ['/c/a.json', '/c/b.json', '/c/c.json'],
  });
  assert.deepEqual(result.captures.duplicates_ignored, ['base[1] duplicates base[0] (identical content)', 'base[2] duplicates base[0] (same capture provenance)']);
  assert.equal(result.comparison.owner.wall.noise_status, 'insufficient_evidence');
});

test('a capture reused across baseline and candidate makes the comparison incompatible', () => {
  const shared = captured(reportOf([100]), 3);
  const result = summarize([captured(reportOf([100]), 1), captured(reportOf([101]), 2), shared], [shared, captured(reportOf([99]), 4), captured(reportOf([98]), 5)], ['owner']);
  assert.equal(result.comparable, false);
  assert.ok(result.incompatibilities.includes('candidate[0] is the same capture as base[2] (identical content)'));
  assert.equal(result.comparison.owner.wall.noise_status, 'incompatible');
  assert.equal(result.comparison.owner.wall.candidate.runs, 2);
});

test('a missing measurement is reported and cannot be assessed', () => {
  const missing = { dashboard: { warm: {} } };
  const result = compareReports([reportOf([100]), reportOf([100]), missing], [reportOf([100]), reportOf([100]), reportOf([100])], ['owner']);
  assert.equal(result.owner.wall.base.missing_runs, 1);
  assert.equal(result.owner.wall.noise_status, 'incompatible');
  assert.equal(result.owner.wall.exceeds_observed_noise, null);
});

test('unequal sample counts are flagged and pooled by observation', () => {
  const series = describeSeries([warmRuns(report([100, 110, 120]), 'owner', 'wall'), warmRuns(report([200]), 'owner', 'wall')]);
  assert.deepEqual(series.samples_per_run, [3, 1]);
  assert.equal(series.unequal_samples, true);
  assert.equal(series.pooled_samples, 4);
});

test('small runs are flagged because nearest-rank p95 equals the maximum', () => {
  const small = describeSeries([warmRuns(report(Array.from({ length: 15 }, (_, index) => 100 + index)), 'owner', 'wall')]);
  assert.equal(small.p95_equals_max_in_runs, 1);
  assert.equal(small.run_p95[0], small.absolute_max);
  const large = describeSeries([warmRuns(report(Array.from({ length: 40 }, (_, index) => 100 + index)), 'owner', 'wall')]);
  assert.equal(large.p95_equals_max_in_runs, 0);
  assert.ok(large.run_p95[0] < large.absolute_max);
});

test('incompatible datasets, scales and servers are flagged instead of combined', () => {
  const tier = (payments, extra = {}) => reportOf([100], { scale: { members: 10000, payments, warmRuns: 15 }, dashboard: { dataset: `p=${payments}`, warm: report([100]).dashboard.warm }, ...extra });
  const problems = incompatibilities([tier(10000), tier(10000)], [tier(100000)], ['owner']);
  assert.ok(problems.some((problem) => problem.includes('dataset')));
  assert.ok(problems.some((problem) => problem.includes('scale')));
  const profiles = incompatibilities([reportOf([100], { profile: 'large' })], [reportOf([100], { profile: 'recent_heavy' })], ['owner']);
  assert.ok(profiles.some((problem) => problem.includes('dataset')));
  const servers = incompatibilities([reportOf([100], { provenance: { postgres_version: '17.1' } })], [reportOf([100], { provenance: { postgres_version: '17.2' } })], ['owner']);
  assert.ok(servers.some((problem) => problem.includes('postgres')));
  const result = summarize([tier(10000)], [tier(100000)], ['owner']);
  assert.equal(result.comparable, false);
  assert.equal(result.comparison.owner.wall.noise_status, 'incompatible');
});

test('legacy captures without provenance stay comparable, are listed and keep their failed attempts', () => {
  const base = [legacy(100, 120, 130, 2), legacy(100, 121, 131), legacy(100, 119, 129)];
  const candidate = [legacy(100, 122, 132), legacy(100, 118, 128), legacy(100, 120, 131)];
  const summary = summarize(base, candidate, ['owner']);
  assert.equal(summary.captures.legacy_without_provenance.length, 6);
  const result = summary.comparison.owner.wall;
  assert.equal(result.noise_status, 'assessed');
  assert.equal(result.base.failed, 2);
  assert.equal(result.exceeds_observed_noise, false);
  assert.equal(result.small_sample_p95, false);
  const repeated = summarize([...base, legacy(100, 120, 130, 2)], candidate, ['owner']);
  assert.deepEqual(repeated.captures.duplicates_ignored, ['base[3] duplicates base[0] (identical content)']);
});

test('workspace delivery separates from the first widget timing and reads old observations safely', () => {
  const timed = (wall, workspace) => ({ ...observation(wall), workspace_delivery_ms: workspace });
  const base = [30, 34, 32].map((workspace, index) => captured({
    ...report([100 + index]),
    dashboard: { warm: { owner: { observations: [timed(100 + index, workspace)] } } },
  }, index + 1));
  const candidate = [21, 24, 22].map((workspace, index) => captured({
    ...report([100 + index]),
    dashboard: { warm: { owner: { observations: [timed(100 + index, workspace)] } } },
  }, index + 10));
  const compared = compareReports(base, candidate, ['owner']).owner;
  assert.equal(compared.first.base.median_run_p50, 10);
  assert.equal(compared.workspace.base.median_run_p50, 32);
  assert.equal(compared.workspace.candidate.median_run_p50, 22);
  assert.ok(compared.workspace.change_pct.p50 < -20);
  assert.equal(compared.workspace.base.pooled_samples, 3);
  const oldComparison = compareReports([report([100, 110, 120])], [report([101, 111, 121])], ['owner']).owner;
  assert.equal(oldComparison.workspace.base.runs, 0);
  assert.equal(oldComparison.workspace.candidate.runs, 0);
  assert.equal(oldComparison.workspace.noise_status, 'insufficient_evidence');
  assert.equal(oldComparison.wall.base.runs, 1);
  const legacyComparison = compareReports([legacy(100, 120, 130)], [legacy(100, 110, 120)], ['owner']).owner;
  assert.equal(legacyComparison.workspace.base.runs, 0);
  assert.equal(legacyComparison.wall.base.median_run_p95, 120);
});

test('a failed request never enters the success percentiles', () => {
  const series = describeSeries([warmRuns(report([100, 110], [5000, 6000]), 'owner', 'wall')]);
  assert.equal(series.failed, 2);
  assert.equal(series.pooled_samples, 2);
  assert.equal(series.absolute_max, 110);
  assert.deepEqual(series.failed_latency, { samples: 2, p50: 5000, max: 6000 });
});

test('paired observations compare deadlines pair and delivery timings without breaking legacy captures', () => {
  const sequential = (wall) => ({
    verdict: 'complete', wall_ms: wall, cash_ms: wall / 2, first_section_ms: 10, workspace_delivery_ms: 5,
    upcoming_ms: 12, expired_ms: 18, deadlines_pair_ms: null, upcoming_delivery_ms: 12, expired_delivery_ms: 18,
  });
  const paired = (wall) => ({
    verdict: 'complete', wall_ms: wall, cash_ms: wall / 2, first_section_ms: 10, workspace_delivery_ms: 5,
    upcoming_ms: null, expired_ms: null, deadlines_pair_ms: 42, upcoming_delivery_ms: 24, expired_delivery_ms: 28,
  });
  const base = [1, 2, 3].map((second) => captured({
    dashboard: { deadline_reads: 'sequential', warm: { owner: { observations: [sequential(100 + second)] } } },
  }, second));
  const candidate = [4, 5, 6].map((second, index) => captured({
    dashboard: { deadline_reads: 'paired', warm: { owner: { observations: [paired(80 + index)] } } },
  }, second));
  const result = summarize(base, candidate, ['owner']);
  assert.equal(result.comparable, true);
  assert.deepEqual(result.captures.deadline_reads, { base: ['sequential'], candidate: ['paired'] });
  const compared = result.comparison.owner;
  assert.equal(compared.deadlines_pair.base.runs, 3);
  assert.equal(compared.deadlines_pair.base.pooled_samples, 0);
  assert.equal(compared.deadlines_pair.base.median_run_p50, null);
  assert.equal(compared.deadlines_pair.candidate.median_run_p50, 42);
  assert.equal(compared.upcoming_delivery.base.median_run_p50, 12);
  assert.equal(compared.upcoming_delivery.candidate.median_run_p50, 24);
  assert.equal(compared.expired_delivery.base.median_run_p50, 18);
  assert.equal(compared.expired_delivery.candidate.median_run_p50, 28);
  assert.equal(compared.wall.candidate.median_run_p50, 81);
  const legacyComparison = compareReports([legacy(100, 120, 130)], [legacy(100, 110, 120)], ['owner']).owner;
  assert.equal(legacyComparison.deadlines_pair.base.runs, 0);
  assert.equal(legacyComparison.upcoming_delivery.base.runs, 0);
  assert.equal(legacyComparison.expired_delivery.base.runs, 0);
});

test('control_upcoming uses the preserved sequential reference for paired reports', () => {
  const row = (planning, execution = 10) => ({
    planning_ms_per_call: planning,
    execution_ms_per_call: execution,
    shared_hit_per_call: 100,
    shared_read_per_call: 1,
    temp_blocks_written_per_call: 0,
  });
  const base = captured({
    ...report([100]),
    dashboard_statements: {
      owner: {
        deadline_reads: 'sequential',
        sections: {
          upcoming: { statements: [row(4)] },
          summary: { statements: [row(7)] },
        },
      },
    },
  }, 1);
  const candidate = captured({
    ...report([100]),
    dashboard_statements: {
      owner: {
        deadline_reads: 'paired',
        sections: {
          deadlines: { statements: [row(99)] },
          summary: { statements: [row(8)] },
        },
        sequential_reference: {
          upcoming: { statements: [row(2)] },
        },
      },
    },
  }, 2);
  const compared = compareReports([base], [candidate], ['owner']).owner.statements;
  assert.equal(compared.control_upcoming.planning_ms_per_call.base, 4);
  assert.equal(compared.control_upcoming.planning_ms_per_call.candidate, 2);
  assert.notEqual(compared.control_upcoming.planning_ms_per_call.candidate, 99);
  const withoutReference = captured({
    ...report([100]),
    dashboard_statements: {
      owner: {
        deadline_reads: 'paired',
        sections: { deadlines: { statements: [row(99)] } },
      },
    },
  }, 3);
  const missing = compareReports([base], [withoutReference], ['owner']).owner.statements;
  assert.equal(missing.control_upcoming.planning_ms_per_call.candidate, null);
});

test('capture provenance recognizes deadline_reads from effective configuration', () => {
  const base = captured({
    ...report([100]),
    provenance: { effective_configuration: { deadline_reads: 'sequential' } },
  }, 1);
  const candidate = captured({
    ...report([100]),
    provenance: { effective_configuration: { deadline_reads: 'paired' } },
  }, 2);
  const result = summarize([base], [candidate], ['owner']);
  assert.deepEqual(result.captures.deadline_reads, { base: ['sequential'], candidate: ['paired'] });
});

test('captures with mismatched statement counts are flagged as incompatible', () => {
  const mismatched = captured({
    ...report([100]),
    dashboard_statements: {
      owner: {
        total: { expected_per_run: 7, observed_per_run: 8, probe_per_run: 8, counts_match: false },
        sections: {},
      },
    },
  }, 2);
  const result = summarize([captured(report([100]), 1)], [mismatched], ['owner']);
  assert.equal(result.comparable, false);
  assert.ok(result.incompatibilities.some((problem) => problem.includes('candidate[0] statement mismatch: owner: expected 7 observed 8 probe 8')));
  assert.deepEqual(result.statement_mismatches.candidate, ['owner: expected 7 observed 8 probe 8']);
  assert.deepEqual(statementMismatches([report([100])]), []);
});
