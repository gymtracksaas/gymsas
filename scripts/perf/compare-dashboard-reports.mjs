import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const round = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100);

export function percentile(values, quantile) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1))];
}

export function median(values) {
  return values.length === 0 ? null : percentile(values, 0.5);
}

const acceptable = new Set(['complete', 'expected_denial']);

function warmRunFromObservations(observations, field) {
  const good = observations.filter((entry) => acceptable.has(entry.verdict) && entry[field] !== null && entry[field] !== undefined);
  const values = good.map((entry) => entry[field]);
  return {
    attempts: observations.length,
    successful: observations.filter((entry) => acceptable.has(entry.verdict)).length,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: values.length === 0 ? null : Math.max(...values),
    values,
    failedValues: observations.filter((entry) => !acceptable.has(entry.verdict)).map((entry) => entry.wall_ms),
  };
}

const newFields = { wall: 'wall_ms', cash: 'cash_ms', first: 'first_section_ms' };

function legacyRun(warm, metric) {
  const timing = metric === 'wall' ? warm.wall : metric === 'first' ? warm.first_section : warm.operations?.dashboard_cash_summary;
  if (!timing) return null;
  return {
    attempts: warm.samples,
    successful: warm.samples - warm.incomplete_or_failed,
    p50: timing.p50_ms,
    p95: timing.p95_ms,
    max: timing.max_ms,
    values: [],
    failedValues: [],
  };
}

export function warmRuns(report, actor, metric) {
  const warm = report.dashboard?.warm?.[actor];
  if (!warm) return null;
  if (Array.isArray(warm.observations)) return warmRunFromObservations(warm.observations, newFields[metric]);
  return legacyRun(warm, metric);
}

function statementOf(report, actor, section) {
  const entry = report.dashboard_statements?.[actor];
  if (!entry) return null;
  if (Array.isArray(entry)) {
    const top = section === 'summary' ? entry.find((row) => row.query.startsWith('WITH RECURSIVE')) : undefined;
    return top ?? null;
  }
  return entry.sections?.[section]?.statements?.[0] ?? null;
}

export function describeSeries(runs) {
  const usable = runs.filter(Boolean);
  const p95s = usable.map((run) => run.p95).filter((value) => value !== null);
  const p50s = usable.map((run) => run.p50).filter((value) => value !== null);
  const maxima = usable.map((run) => run.max).filter((value) => value !== null);
  const pooled = usable.flatMap((run) => run.values);
  const failed = usable.flatMap((run) => run.failedValues);
  const medianP95 = median(p95s);
  return {
    runs: usable.length,
    attempts: usable.reduce((sum, run) => sum + run.attempts, 0),
    successful: usable.reduce((sum, run) => sum + run.successful, 0),
    failed: usable.reduce((sum, run) => sum + run.attempts - run.successful, 0),
    run_p50: p50s.map(round),
    run_p95: p95s.map(round),
    median_run_p50: round(median(p50s)),
    median_run_p95: round(medianP95),
    min_run_p95: round(p95s.length ? Math.min(...p95s) : null),
    max_run_p95: round(p95s.length ? Math.max(...p95s) : null),
    p95_spread_pct: medianP95 ? round(((Math.max(...p95s) - Math.min(...p95s)) / medianP95) * 100) : null,
    absolute_max: round(maxima.length ? Math.max(...maxima) : null),
    pooled_p50: round(percentile(pooled, 0.5)),
    pooled_p95: round(percentile(pooled, 0.95)),
    pooled_samples: pooled.length,
    failed_latency: failed.length ? { samples: failed.length, p50: round(percentile(failed, 0.5)), max: round(Math.max(...failed)) } : null,
  };
}

function change(base, candidate) {
  if (base === null || candidate === null || !base) return null;
  return round(((candidate - base) / base) * 100);
}

export function compareReports(baseReports, candidateReports, actors) {
  const result = {};
  for (const actor of actors) {
    result[actor] = {};
    for (const metric of ['cash', 'wall', 'first']) {
      const base = describeSeries(baseReports.map((report) => warmRuns(report, actor, metric)));
      const candidate = describeSeries(candidateReports.map((report) => warmRuns(report, actor, metric)));
      const noise = Math.max(base.p95_spread_pct ?? 0, candidate.p95_spread_pct ?? 0);
      const p50Change = change(base.median_run_p50, candidate.median_run_p50);
      const p95Change = change(base.median_run_p95, candidate.median_run_p95);
      result[actor][metric] = {
        base,
        candidate,
        change_pct: { p50: p50Change, p95: p95Change, absolute_max: change(base.absolute_max, candidate.absolute_max) },
        exceeds_observed_noise: p95Change !== null && Math.abs(p95Change) > noise,
      };
    }
    const statements = {};
    for (const [label, section] of [['cash', 'summary'], ['control_upcoming', 'upcoming']]) {
      const pick = (reports) => reports.map((report) => statementOf(report, actor, section)).filter(Boolean);
      const average = (rows, field) => round(median(rows.map((row) => row[field]).filter((value) => value !== undefined)));
      const baseRows = pick(baseReports);
      const candidateRows = pick(candidateReports);
      statements[label] = Object.fromEntries(['planning_ms_per_call', 'execution_ms_per_call', 'shared_hit_per_call', 'shared_read_per_call', 'temp_blocks_written_per_call']
        .map((field) => [field, { base: average(baseRows, field), candidate: average(candidateRows, field) }]));
    }
    result[actor].statements = statements;
  }
  return result;
}

function reliability(reports) {
  return reports.map((report) => {
    const cells = report.dashboard_concurrency;
    if (Array.isArray(cells)) {
      return { cells: cells.length, attempts: cells.reduce((sum, cell) => sum + cell.summary.attempts, 0), unacceptable: cells.reduce((sum, cell) => sum + cell.summary.unacceptable, 0) };
    }
    const contention = report.dashboard?.contention;
    return contention ? { cells: 1, attempts: contention.attempts, unacceptable: contention.incomplete_or_failed } : null;
  });
}

export function summarize(baseReports, candidateReports, actors) {
  return { comparison: compareReports(baseReports, candidateReports, actors), reliability: { base: reliability(baseReports), candidate: reliability(candidateReports) } };
}

function load(list) {
  return list.split(',').filter(Boolean).map((path) => JSON.parse(readFileSync(path, 'utf8')));
}

function table(summaryResult) {
  const lines = ['| Actor | Metric | Base median p95 [min–max] | Candidate median p95 [min–max] | Change | Base abs max | Candidate abs max | Failed (base/cand) | Beyond noise |', '|---|---|---|---|---|---|---|---|---|'];
  for (const [actor, metrics] of Object.entries(summaryResult.comparison)) {
    for (const metric of ['cash', 'wall', 'first']) {
      const row = metrics[metric];
      const range = (series) => `${series.median_run_p95} [${series.min_run_p95}–${series.max_run_p95}]`;
      lines.push(`| ${actor} | ${metric} | ${range(row.base)} | ${range(row.candidate)} | ${row.change_pct.p95}% | ${row.base.absolute_max} | ${row.candidate.absolute_max} | ${row.base.failed}/${row.candidate.failed} | ${row.exceeds_observed_noise ? 'yes' : 'no'} |`);
    }
  }
  return lines.join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = Object.fromEntries(process.argv.slice(2).map((arg) => arg.replace(/^--/, '').split('=')));
  if (!args.base || !args.candidate) {
    process.stderr.write('usage: compare-dashboard-reports.mjs --base=a.json,b.json --candidate=c.json,d.json [--actors=owner,site_restricted_summary_role] [--format=json|table]\n');
    process.exit(2);
  }
  const actors = (args.actors ?? 'owner,site_restricted_summary_role').split(',');
  const summaryResult = summarize(load(args.base), load(args.candidate), actors);
  process.stdout.write(args.format === 'json' ? `${JSON.stringify(summaryResult, null, 2)}\n` : `${table(summaryResult)}\n`);
}
