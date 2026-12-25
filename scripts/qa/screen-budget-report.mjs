#!/usr/bin/env node
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

function compareUtf16(left, right) {
  if (left === right) return 0;
  return left < right ? -1 : 1;
}

export const TARGETS = Object.freeze({
  contextShareMax: 0.15,
  warmNavigationMs: 800,
  minWarmSamples: 2,
});

function percentile(values, fraction) {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  return sorted[Math.min(sorted.length - 1, Math.ceil(fraction * sorted.length) - 1)];
}

export function collectBudgetFiles(root) {
  const found = [];
  const visit = (directory) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) visit(path);
      else if (entry.startsWith('screen-request-budget') && entry.endsWith('.json')) found.push(path);
    }
  };
  visit(root);
  return found.sort(compareUtf16);
}

function inlineBudgets(resultsFile) {
  const runs = [];
  const visit = (node) => {
    if (Array.isArray(node)) return node.forEach(visit);
    if (!node || typeof node !== 'object') return;
    if (Array.isArray(node.attachments)) {
      for (const attachment of node.attachments) {
        if (attachment?.name === 'screen-request-budget.json' && typeof attachment.body === 'string') {
          runs.push(JSON.parse(Buffer.from(attachment.body, 'base64').toString('utf8')));
        }
      }
    }
    Object.values(node).forEach(visit);
  };
  visit(JSON.parse(readFileSync(resultsFile, 'utf8')));
  return runs;
}

export function collectBudgetRuns(root) {
  const runs = collectBudgetFiles(root).map((file) => JSON.parse(readFileSync(file, 'utf8')));
  const visit = (directory) => {
    for (const entry of readdirSync(directory)) {
      const path = join(directory, entry);
      if (statSync(path).isDirectory()) visit(path);
      else if (entry === 'results.json') runs.push(...inlineBudgets(path));
    }
  };
  visit(root);
  return runs;
}

export function summarize(runs) {
  const byProject = new Map();
  for (const run of runs) {
    if (!run || typeof run.project !== 'string' || !Array.isArray(run.measurements)) {
      throw new Error('Invalid screen budget attachment.');
    }
    const project = byProject.get(run.project) ?? { runs: 0, screens: new Map() };
    project.runs += 1;
    for (const measurement of run.measurements) {
      const screen = project.screens.get(measurement.screen) ?? { samples: [], calls: 0, contextCalls: 0 };
      screen.samples.push({ elapsedMs: measurement.elapsedMs, pass: Number.isInteger(measurement.pass) ? measurement.pass : null });
      screen.calls += measurement.calls.length;
      screen.contextCalls += measurement.contextCalls;
      project.screens.set(measurement.screen, screen);
    }
    byProject.set(run.project, project);
  }

  return [...byProject].map(([project, { runs: runCount, screens }]) => {
    let calls = 0;
    let contextCalls = 0;
    const rows = [...screens].map(([screen, value]) => {
      calls += value.calls;
      contextCalls += value.contextCalls;
      const passes = value.samples.every((sample) => sample.pass !== null);
      const cold = passes
        ? value.samples.filter((sample) => sample.pass === 0).map((sample) => sample.elapsedMs)
        : value.samples.slice(0, 1).map((sample) => sample.elapsedMs);
      const warm = passes
        ? value.samples.filter((sample) => sample.pass > 0).map((sample) => sample.elapsedMs)
        : value.samples.slice(1).map((sample) => sample.elapsedMs);
      const warmMedian = warm.length >= TARGETS.minWarmSamples ? percentile(warm, 0.5) : null;
      return {
        screen,
        samples: value.samples.length,
        coldMs: percentile(cold, 0.5),
        warmSamples: warm.length,
        warmMedianMs: warmMedian,
        warmP95Ms: warmMedian === null ? null : percentile(warm, 0.95),
        warmTarget: warmMedian === null ? 'insufficient-samples' : warmMedian <= TARGETS.warmNavigationMs ? 'pass' : 'miss',
        callsPerLoad: value.calls / value.samples.length,
        contextCallsPerLoad: value.contextCalls / value.samples.length,
      };
    });
    const contextShare = calls === 0 ? 0 : contextCalls / calls;
    return {
      project,
      runs: runCount,
      calls,
      contextCalls,
      contextShare,
      contextTarget: contextShare <= TARGETS.contextShareMax ? 'pass' : 'miss',
      screens: rows,
    };
  });
}

export function formatSummary(summary) {
  const lines = [];
  for (const project of summary) {
    lines.push(`## ${project.project} (${project.runs} run${project.runs === 1 ? '' : 's'})`);
    lines.push(`context share ${(project.contextShare * 100).toFixed(1)}% of ${project.calls} API calls in the measured screen walkthrough (target ≤${TARGETS.contextShareMax * 100}%: ${project.contextTarget})`);
    lines.push('| screen | samples | first visit ms | repeat samples | repeat p50 ms | repeat p95 ms | repeat target | calls/load | context/load |');
    lines.push('|---|---|---|---|---|---|---|---|---|');
    for (const row of project.screens) {
      lines.push(`| ${row.screen} | ${row.samples} | ${row.coldMs ?? '-'} | ${row.warmSamples} | ${row.warmMedianMs ?? '-'} | ${row.warmP95Ms ?? '-'} | ${row.warmTarget} | ${row.callsPerLoad.toFixed(2)} | ${row.contextCallsPerLoad.toFixed(2)} |`);
    }
    lines.push('');
  }
  lines.push('Timings run from document navigation to the visible heading and exclude request settling. First visit and repeat visit describe this browser session only, not server instance state. They are local disposable-stack figures, not hosted DEV or production measurements.');
  return lines.join('\n');
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const root = process.argv[2] ?? 'test-results';
  const runs = collectBudgetRuns(root);
  if (runs.length === 0) {
    console.error(`No screen-request-budget attachments found under ${root}. Run screen-requests.spec.ts first.`);
    process.exit(1);
  }
  const summary = summarize(runs);
  console.log(process.argv.includes('--json') ? JSON.stringify(summary, null, 2) : formatSummary(summary));
}
