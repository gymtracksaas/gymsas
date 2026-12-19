import { createHash } from 'node:crypto';
import { readFileSync, realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const round = (value) => (value === null || value === undefined ? null : Math.round(value * 100) / 100);

export function percentile(values, quantile) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  return sorted[Math.max(0, Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1))];
}

export function median(values) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = sorted.length / 2;
  return sorted.length % 2 === 1 ? sorted[Math.floor(middle)] : (sorted[middle - 1] + sorted[middle]) / 2;
}

export const minimumRunsForNoise = 3;
export const nearestRankMaximumBelow = 20;

const acceptable = new Set(['complete', 'expected_denial']);

function warmRunFromObservations(observations, field) {
  if (!observations.some((entry) => Object.hasOwn(entry, field))) return null;
  const good = observations.filter((entry) => acceptable.has(entry.verdict) && entry[field] !== null && entry[field] !== undefined);
  const values = good.map((entry) => entry[field]);
  return {
    attempts: observations.length,
    samples: values.length,
    successful: observations.filter((entry) => acceptable.has(entry.verdict)).length,
    p50: percentile(values, 0.5),
    p95: percentile(values, 0.95),
    max: values.length === 0 ? null : Math.max(...values),
    values,
    failedValues: observations.filter((entry) => !acceptable.has(entry.verdict)).map((entry) => entry.wall_ms),
  };
}

const newFields = {
  wall: 'wall_ms',
  cash: 'cash_ms',
  first: 'first_section_ms',
  workspace: 'workspace_delivery_ms',
  deadlines_pair: 'deadlines_pair_ms',
  upcoming_delivery: 'upcoming_delivery_ms',
  expired_delivery: 'expired_delivery_ms',
};
const metricLabels = {
  cash: 'cash_summary',
  wall: 'wall',
  first: 'first_widget',
  workspace: 'workspace_delivery',
  deadlines_pair: 'deadlines_pair',
  upcoming_delivery: 'upcoming_delivery',
  expired_delivery: 'expired_delivery',
};
const timingMetrics = ['cash', 'wall', 'first', 'workspace', 'deadlines_pair', 'upcoming_delivery', 'expired_delivery'];

function legacyRun(warm, metric) {
  if (metric !== 'cash' && metric !== 'wall' && metric !== 'first') return null;
  const timing = metric === 'wall' ? warm.wall : metric === 'first' ? warm.first_section : warm.operations?.dashboard_cash_summary;
  if (!timing) return null;
  return {
    attempts: warm.samples,
    samples: warm.samples - warm.incomplete_or_failed,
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
  if (section === 'upcoming') {
    const reference = entry.sequential_reference?.upcoming?.statements?.[0];
    if (reference) return reference;
    if (entry.deadline_reads === 'paired') return null;
    return entry.sections?.upcoming?.statements?.[0] ?? null;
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
  const sampleCounts = usable.map((run) => run.samples);
  const medianP95 = median(p95s);
  return {
    runs: usable.length,
    missing_runs: runs.length - usable.length,
    attempts: usable.reduce((sum, run) => sum + run.attempts, 0),
    successful: usable.reduce((sum, run) => sum + run.successful, 0),
    failed: usable.reduce((sum, run) => sum + run.attempts - run.successful, 0),
    samples_per_run: sampleCounts,
    unequal_samples: new Set(sampleCounts).size > 1,
    p95_equals_max_in_runs: sampleCounts.filter((count) => count < nearestRankMaximumBelow).length,
    run_p50: p50s.map(round),
    run_p95: p95s.map(round),
    median_run_p50: round(median(p50s)),
    median_run_p95: round(medianP95),
    min_run_p95: round(p95s.length ? Math.min(...p95s) : null),
    max_run_p95: round(p95s.length ? Math.max(...p95s) : null),
    p95_spread_pct: p95s.length >= minimumRunsForNoise && medianP95 ? round(((Math.max(...p95s) - Math.min(...p95s)) / medianP95) * 100) : null,
    absolute_max: round(maxima.length ? Math.max(...maxima) : null),
    pooled_p50: round(percentile(pooled, 0.5)),
    pooled_p95: round(percentile(pooled, 0.95)),
    pooled_samples: pooled.length,
    failed_latency: failed.length ? { samples: failed.length, p50: round(percentile(failed, 0.5)), max: round(Math.max(...failed)) } : null,
  };
}

function deadlineReads(report) {
  const value = report?.dashboard?.deadline_reads ?? report?.provenance?.effective_configuration?.deadline_reads ?? null;
  return typeof value === 'string' ? value : null;
}

function captureIdentity(report) {
  const provenance = report?.provenance;
  const generated = typeof provenance?.generated_at === 'string' ? provenance.generated_at : null;
  const strategy = deadlineReads(report);
  return {
    content: createHash('sha256').update(JSON.stringify(report)).digest('hex'),
    run: generated ? [generated, provenance.git_head ?? '', report.site_clock?.start?.utc ?? '', ...(strategy ? [strategy] : [])].join('|') : null,
  };
}

export function statementMismatches(reports) {
  const mismatches = [];
  for (const report of reports) {
    const entries = report?.dashboard_statements;
    if (!entries || typeof entries !== 'object' || Array.isArray(entries)) continue;
    for (const [actor, entry] of Object.entries(entries)) {
      if (!entry || typeof entry !== 'object') continue;
      const check = (label, value) => {
        if (value?.counts_match !== false) return;
        const probe = value.probe_per_run === undefined ? '' : ` probe ${value.probe_per_run}`;
        mismatches.push(`${label}: expected ${value.expected_per_run} observed ${value.observed_per_run}${probe}`);
      };
      check(actor, entry.total);
      for (const [section, value] of Object.entries(entry.sections ?? {})) check(`${actor} ${section}`, value);
      for (const [section, value] of Object.entries(entry.sequential_reference ?? {})) check(`${actor} reference ${section}`, value);
    }
  }
  return mismatches;
}

function sameCapture(left, right) {
  if (left.path && right.path && left.path === right.path) return 'same file';
  if (left.identity.content === right.identity.content) return 'identical content';
  if (left.identity.run && left.identity.run === right.identity.run) return 'same capture provenance';
  return null;
}

function captureSets(baseReports, candidateReports, paths = {}) {
  const entries = (reports, group) => reports.map((report, index) => ({
    label: `${group}[${index}]`, group, index, report, path: paths[group]?.[index] ?? null, identity: captureIdentity(report),
  }));
  const all = [...entries(baseReports, 'base'), ...entries(candidateReports, 'candidate')];
  const duplicates = [];
  const shared = [];
  const kept = { base: [], candidate: [] };
  for (const entry of all) {
    const earlier = all.slice(0, all.indexOf(entry)).map((other) => [other, sameCapture(other, entry)]).find(([, reason]) => reason);
    if (!earlier) {
      kept[entry.group].push(entry.report);
      continue;
    }
    const [other, reason] = earlier;
    if (other.group === entry.group) duplicates.push(`${entry.label} duplicates ${other.label} (${reason})`);
    else shared.push(`${entry.label} is the same capture as ${other.label} (${reason})`);
  }
  return {
    base: kept.base,
    candidate: kept.candidate,
    duplicates,
    shared,
    legacy_without_provenance: all.filter((entry) => entry.identity.run === null).map((entry) => entry.label),
  };
}

const comparableScale = ['members', 'payments', 'warmRuns', 'warmupRuns'];

function fingerprint(report) {
  const scale = report.scale ?? {};
  return {
    dataset: report.profile ?? report.dashboard?.dataset ?? null,
    profile_definition: report.profile_definition ? JSON.stringify(report.profile_definition) : null,
    scale: JSON.stringify(Object.fromEntries(comparableScale.filter((key) => scale[key] !== undefined).map((key) => [key, scale[key]]))),
    postgres: report.provenance?.postgres_version ?? report.server?.version ?? null,
    cpus: report.provenance?.host_resources?.cpus ?? report.host?.cpus ?? null,
  };
}

export function incompatibilities(baseReports, candidateReports, actors, paths = {}) {
  const problems = [...captureSets(baseReports, candidateReports, paths).shared];
  const labelled = [...baseReports.map((report, index) => [`base[${index}]`, report]), ...candidateReports.map((report, index) => [`candidate[${index}]`, report])];
  if (labelled.length === 0) return ['no reports were supplied'];
  const [firstLabel, first] = labelled[0];
  const reference = fingerprint(first);
  for (const [label, report] of labelled.slice(1)) {
    const current = fingerprint(report);
    for (const key of Object.keys(reference)) {
      if (reference[key] !== null && current[key] !== null && reference[key] !== current[key]) {
        problems.push(`${label} differs from ${firstLabel} in ${key}: ${current[key]} vs ${reference[key]}`);
      }
    }
  }
  for (const [label, report] of labelled) {
    for (const actor of actors) {
      if (!report.dashboard?.warm?.[actor]) problems.push(`${label} has no warm measurements for ${actor}`);
    }
    for (const mismatch of statementMismatches([report])) problems.push(`${label} statement mismatch: ${mismatch}`);
  }
  return problems;
}

function change(base, candidate) {
  if (base === null || candidate === null || !base) return null;
  return round(((candidate - base) / base) * 100);
}

export function compareReports(suppliedBase, suppliedCandidate, actors, paths = {}) {
  const result = {};
  const problems = incompatibilities(suppliedBase, suppliedCandidate, actors, paths);
  const { base: baseReports, candidate: candidateReports } = captureSets(suppliedBase, suppliedCandidate, paths);
  for (const actor of actors) {
    result[actor] = {};
    for (const metric of timingMetrics) {
      const base = describeSeries(baseReports.map((report) => warmRuns(report, actor, metric)));
      const candidate = describeSeries(candidateReports.map((report) => warmRuns(report, actor, metric)));
      const p50Change = change(base.median_run_p50, candidate.median_run_p50);
      const p95Change = change(base.median_run_p95, candidate.median_run_p95);
      let noiseStatus = 'assessed';
      if (problems.length > 0) noiseStatus = 'incompatible';
      else if (base.runs < minimumRunsForNoise || candidate.runs < minimumRunsForNoise
        || base.p95_spread_pct === null || candidate.p95_spread_pct === null) noiseStatus = 'insufficient_evidence';
      const noise = noiseStatus === 'assessed' ? Math.max(base.p95_spread_pct, candidate.p95_spread_pct) : null;
      result[actor][metric] = {
        base,
        candidate,
        change_pct: { p50: p50Change, p95: p95Change, absolute_max: change(base.absolute_max, candidate.absolute_max) },
        noise_status: noiseStatus,
        observed_noise_pct: noise,
        exceeds_observed_noise: noiseStatus === 'assessed' && p95Change !== null ? Math.abs(p95Change) > noise : null,
        small_sample_p95: base.p95_equals_max_in_runs > 0 || candidate.p95_equals_max_in_runs > 0,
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

export function summarize(baseReports, candidateReports, actors, paths = {}) {
  const problems = incompatibilities(baseReports, candidateReports, actors, paths);
  const sets = captureSets(baseReports, candidateReports, paths);
  return {
    comparable: problems.length === 0,
    incompatibilities: problems,
    captures: {
      supplied: { base: baseReports.length, candidate: candidateReports.length },
      distinct: { base: sets.base.length, candidate: sets.candidate.length },
      duplicates_ignored: sets.duplicates,
      legacy_without_provenance: sets.legacy_without_provenance,
      deadline_reads: {
        base: [...new Set(sets.base.map(deadlineReads).filter(Boolean))],
        candidate: [...new Set(sets.candidate.map(deadlineReads).filter(Boolean))],
      },
    },
    statement_mismatches: {
      base: statementMismatches(sets.base),
      candidate: statementMismatches(sets.candidate),
    },
    note: 'exceeds_observed_noise is a heuristic: the change in median run p95 compared with the largest observed (max-min)/median spread of run p95 across at least three runs per variant. It is not a statistical significance test. Percentiles are nearest-rank; with fewer than 20 samples per run a run p95 equals its maximum.',
    comparison: compareReports(baseReports, candidateReports, actors, paths),
    reliability: { base: reliability(sets.base), candidate: reliability(sets.candidate) },
  };
}

function load(list) {
  const paths = list.split(',').filter(Boolean).map((path) => realpathSync(path));
  return { paths, reports: paths.map((path) => JSON.parse(readFileSync(path, 'utf8'))) };
}

function table(summaryResult) {
  const lines = ['| Actor | Metric | Base median p95 [min–max] | Candidate median p95 [min–max] | Change | Base abs max | Candidate abs max | Failed (base/cand) | Beyond noise |', '|---|---|---|---|---|---|---|---|---|'];
  const { captures } = summaryResult;
  lines.unshift(`Distinct captures: base ${captures.distinct.base} of ${captures.supplied.base}, candidate ${captures.distinct.candidate} of ${captures.supplied.candidate} (noise needs ${minimumRunsForNoise} per variant)`, '');
  if (captures.duplicates_ignored.length) lines.unshift(`DUPLICATE CAPTURES IGNORED: ${captures.duplicates_ignored.join('; ')}`, '');
  if (!summaryResult.comparable) lines.unshift(`INCOMPATIBLE REPORTS: ${summaryResult.incompatibilities.join('; ')}`, '');
  for (const [actor, metrics] of Object.entries(summaryResult.comparison)) {
    for (const metric of timingMetrics) {
      const row = metrics[metric];
      const range = (series) => `${series.median_run_p95} [${series.min_run_p95}–${series.max_run_p95}]`;
      lines.push(`| ${actor} | ${metricLabels[metric]} | ${range(row.base)} | ${range(row.candidate)} | ${row.change_pct.p95}% | ${row.base.absolute_max} | ${row.candidate.absolute_max} | ${row.base.failed}/${row.candidate.failed} | ${row.exceeds_observed_noise === null ? row.noise_status : row.exceeds_observed_noise ? 'yes' : 'no'}${row.small_sample_p95 ? ' (p95=max)' : ''} |`);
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
  const base = load(args.base);
  const candidate = load(args.candidate);
  const summaryResult = summarize(base.reports, candidate.reports, actors, { base: base.paths, candidate: candidate.paths });
  process.stdout.write(args.format === 'json' ? `${JSON.stringify(summaryResult, null, 2)}\n` : `${table(summaryResult)}\n`);
}
