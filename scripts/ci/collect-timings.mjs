#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  discoverCircleConfig,
  encodeProjectSlugPath,
  pipelineRef,
  pipelineSha,
  redactSecrets,
  fetchJson,
  fetchText,
  fetchAllWorkflowJobs,
  fetchProjectPipelines,
  fetchWorkflowsForPipeline,
  fetchJobDetail,
  parseActionOutput,
  CIRCLE_API_V2,
} from './circleci-inspect.mjs';

const CATEGORIES = [
  'browser-e2e',
  'delivery-tests',
  'deps-frozen-install',
  'db-tests',
  'web-unit',
  'api-tests',
  'lint/typecheck',
  'flaky',
  'infra',
  'unknown',
];

const EXCLUDED_OVERLAP_BRANCHES = new Set([
  'main',
  'master',
  'develop',
  'ops/delivery-policy',
  'ops/delivery-state',
]);

const CACHE_FETCH_CONCURRENCY = 6;
const MAX_PAGES = 1000;

function toEpoch(value) {
  if (value === null || value === undefined) return null;
  if (typeof value === 'number') return Number.isFinite(value) ? value : null;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function secondsBetween(start, end) {
  const a = toEpoch(start);
  const b = toEpoch(end);
  if (a === null || b === null) return null;
  return (b - a) / 1000;
}

function nonNegative(value) {
  return Number.isFinite(value) && value >= 0 ? value : null;
}

function positiveLimit(value, fallback = 60) {
  const numeric = Number(value);
  return Number.isFinite(numeric) && numeric >= 1 ? Math.floor(numeric) : fallback;
}

export function percentile(values, p) {
  const nums = (Array.isArray(values) ? values : [])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value))
    .sort((a, b) => a - b);
  if (nums.length === 0) return null;
  const percent = Number(p);
  if (!Number.isFinite(percent)) return null;
  const index = Math.ceil((percent / 100) * nums.length) - 1;
  return nums[Math.max(0, Math.min(nums.length - 1, index))];
}

export function median(values) {
  return percentile(values, 50);
}

export function p95(values) {
  return percentile(values, 95);
}

export function min(values) {
  const nums = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (nums.length === 0) return null;
  return Math.min(...nums);
}

export function max(values) {
  const nums = (Array.isArray(values) ? values : []).map(Number).filter(Number.isFinite);
  if (nums.length === 0) return null;
  return Math.max(...nums);
}

export function queueWaitSeconds(job, workflow) {
  if (!job || typeof job !== 'object') return null;
  const detail = job._detail && typeof job._detail === 'object' ? job._detail : null;
  let seconds = detail ? nonNegative(secondsBetween(detail.queued_at, detail.start_time)) : null;
  if (seconds === null) {
    seconds = nonNegative(secondsBetween(job.queued_at ?? job.created_at, job.started_at));
  }
  if (seconds === null) {
    const isRoot = !Array.isArray(job.dependencies) || job.dependencies.length === 0;
    if (isRoot) seconds = nonNegative(secondsBetween(workflow?.created_at, job.started_at));
  }
  return seconds;
}

function collectStepText(input, depth = 0) {
  if (depth > 10) return '';
  if (input === null || input === undefined) return '';
  if (typeof input === 'string') return input;
  if (typeof input === 'number' || typeof input === 'boolean') return String(input);
  if (Array.isArray(input)) return input.map((item) => collectStepText(item, depth + 1)).join('\n');
  if (typeof input === 'object') {
    const parts = [];
    for (const key of ['name', 'step', 'title', 'output', 'message', 'status', 'result', 'summary', 'text']) {
      if (input[key] !== undefined) parts.push(collectStepText(input[key], depth + 1));
    }
    if (input.actions !== undefined) parts.push(collectStepText(input.actions, depth + 1));
    if (input.steps !== undefined) parts.push(collectStepText(input.steps, depth + 1));
    return parts.join('\n');
  }
  return '';
}

export function classifyColdWarm(input) {
  const text = collectStepText(input).toLowerCase();
  if (/no cache is found|no cache found|cache miss|not found in cache/.test(text)) return 'cold';
  if (/found a cache from job|cache hit|restored cache/.test(text)) return 'warm';
  return 'unknown';
}

function isFailedStatus(status) {
  const value = String(status ?? '').toLowerCase();
  if (!value) return false;
  const terminalSuccess = new Set(['success', 'passed', 'ok', 'success_with_warnings']);
  const nonFailure = new Set(['canceled', 'cancelled', 'on_hold', 'running', 'queued', 'not_run', 'skipped', 'pending']);
  if (terminalSuccess.has(value)) return false;
  if (nonFailure.has(value)) return false;
  return true;
}

function isFailedJob(job) {
  if (!job || typeof job !== 'object') return false;
  if (typeof job.failed === 'boolean') return job.failed;
  if (typeof job.status === 'string') return isFailedStatus(job.status);
  return true;
}

function failedStepText(job) {
  const steps = Array.isArray(job?._detail?.steps) ? job._detail.steps : [];
  return steps
    .filter((step) => Array.isArray(step?.actions) && step.actions.some((action) => action?.failed))
    .map((step) => {
      const actionText = step.actions
        .filter((action) => action?.failed)
        .map((action) => [action?.name, action?.output, action?.message].filter(Boolean).join(' '))
        .join(' ');
      return [step?.name, actionText].filter(Boolean).join(' ');
    })
    .join(' ')
    .trim();
}

export function failureCategory(job) {
  const source = job && typeof job === 'object' ? job : {};
  if (typeof source.failureCategory === 'string') return source.failureCategory;
  const stepText = failedStepText(source);
  if (stepText) {
    if (/install frozen application dependencies|frozen-lockfile|err_pnpm_outdated_lockfile|err_pnpm_minimum_release_age_violation/i.test(stepText)) {
      return 'deps-frozen-install';
    }
    if (/lint web|typecheck web|lint api|typecheck api|lint and typecheck browser acceptance/i.test(stepText)) {
      return 'lint/typecheck';
    }
  }
  const text = [
    source.name,
    source.job,
    source.step,
    source.message,
    source.error,
    source.output,
    source.reason,
    source.title,
  ]
    .filter(Boolean)
    .join(' ')
    .toLowerCase();
  if (/deps|frozen|lockfile|err_pnpm_outdated_lockfile|err_pnpm_minimum_release_age_violation|pnpm install|\binstall\b/.test(text)) return 'deps-frozen-install';
  if (/lint|typecheck|tsc|eslint/.test(text)) return 'lint/typecheck';
  if (/delivery/.test(text)) return 'delivery-tests';
  if (/database|\bdb\b/.test(text)) return 'db-tests';
  if (/member-browser-validation|playwright|chromium/.test(text)) return 'browser-e2e';
  if (/api-(?:e2e|unit)-validation/.test(text)) return 'api-tests';
  if (/web-validation|web.*unit|\bunit\b/.test(text)) return 'web-unit';
  if (/flaky|retry/.test(text)) return 'flaky';
  if (/timeout|infra|docker|network|runner|resource/.test(text)) return 'infra';
  return 'unknown';
}

function normalizeFailureInput(input) {
  if (!input) return [];
  if (Array.isArray(input)) {
    const allPipelineLike =
      input.length > 0 &&
      input.every(
        (item) => item && typeof item === 'object' && (Array.isArray(item.jobs) || Array.isArray(item.failedJobs)),
      );
    if (allPipelineLike) return input;
    const groups = new Map();
    for (const job of input) {
      const key = job?.pipelineId ?? job?.pipeline_id ?? job?.pipeline ?? job?.id ?? 'pipeline';
      if (!groups.has(key)) groups.set(key, { id: key, jobs: [] });
      groups.get(key).jobs.push(job);
    }
    return [...groups.values()];
  }
  if (typeof input === 'object') {
    if (Array.isArray(input.pipelines)) return input.pipelines;
    if (Array.isArray(input.items)) return input.items;
    return [input];
  }
  return [];
}

export function classifyFailures(input) {
  const pipelines = normalizeFailureInput(input);
  const categories = {};
  for (const category of CATEGORIES) categories[category] = { uniquePipelines: 0, rawJobs: 0 };
  const byPipelineId = new Map();
  const ordered = [];
  let failedWorkflowRuns = 0;
  let rawFailedJobs = 0;
  for (const pipeline of pipelines) {
    const jobs = Array.isArray(pipeline?.jobs)
      ? pipeline.jobs
      : Array.isArray(pipeline?.failedJobs)
        ? pipeline.failedJobs
        : [];
    const failedJobs = jobs.filter(isFailedJob);
    if (failedJobs.length === 0) continue;
    failedWorkflowRuns += 1;
    rawFailedJobs += failedJobs.length;
    const id = pipeline?.id ?? pipeline?.pipelineId ?? pipeline?.pipeline_id ?? null;
    let group = id === null ? null : byPipelineId.get(id);
    if (!group) {
      group = { id, workflowCount: 0, failedJobCount: 0, jobs: [] };
      if (id !== null) byPipelineId.set(id, group);
      ordered.push(group);
    }
    group.workflowCount += 1;
    group.failedJobCount += failedJobs.length;
    group.jobs.push(...failedJobs);
  }
  const failedPipelines = [];
  for (const group of ordered) {
    const seen = new Set();
    for (const job of group.jobs) {
      const category = failureCategory(job);
      if (!categories[category]) categories[category] = { uniquePipelines: 0, rawJobs: 0 };
      categories[category].rawJobs += 1;
      seen.add(category);
    }
    for (const category of seen) categories[category].uniquePipelines += 1;
    failedPipelines.push({
      id: group.id,
      workflowCount: group.workflowCount,
      categories: [...seen],
      failedJobCount: group.failedJobCount,
    });
  }
  return {
    uniqueFailedPipelines: ordered.length,
    failedWorkflowRuns,
    rawFailedJobs,
    failedPipelines,
    categories,
  };
}

function numberValue(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
}

function sumField(a, b) {
  const left = numberValue(a);
  const right = numberValue(b);
  if (left === null || right === null) return null;
  return left + right;
}

function numberField(source, ...keys) {
  if (!source || typeof source !== 'object') return null;
  for (const key of keys) {
    const value = numberValue(source[key]);
    if (value !== null) return value;
  }
  return null;
}

function durationField(metrics, key) {
  if (!metrics || typeof metrics !== 'object') return null;
  const nested = metrics.duration_metrics;
  if (nested && typeof nested === 'object') {
    const value = numberValue(nested[key]);
    if (value !== null) return value;
  }
  for (const name of [`${key}_duration`, `duration_${key}`]) {
    const value = numberValue(metrics[name]);
    if (value !== null) return value;
  }
  return null;
}

function isPlainRecord(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function describeMetricValue(value) {
  if (typeof value === 'string') {
    const trimmed = value.trim();
    return JSON.stringify(trimmed.length > 200 ? trimmed.slice(0, 200) : trimmed);
  }
  if (typeof value === 'number') return String(value);
  if (typeof value === 'boolean') return String(value);
  if (Array.isArray(value)) return 'array';
  return 'object';
}

function strictMetricValue(source, key, label) {
  if (!isPlainRecord(source) || !Object.prototype.hasOwnProperty.call(source, key)) return null;
  const raw = source[key];
  if (raw === undefined || raw === null) return null;
  let numeric;
  if (typeof raw === 'number') {
    numeric = raw;
  } else if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === '') {
      throw new Error(`Invalid CircleCI Insights metric "${label}": empty value.`);
    }
    numeric = Number(trimmed);
  } else {
    throw new Error(
      `Invalid CircleCI Insights metric "${label}": expected a finite non-negative number, received ${describeMetricValue(raw)}.`,
    );
  }
  if (!Number.isFinite(numeric) || numeric < 0) {
    throw new Error(
      `Invalid CircleCI Insights metric "${label}": expected a finite non-negative number, received ${describeMetricValue(raw)}.`,
    );
  }
  return numeric;
}

const INSIGHTS_METRIC_ALIASES = [
  ['total_runs', 'totalRuns'],
  ['failed_runs', 'failedRuns'],
  ['success_rate', 'successRate'],
  ['total_credits_used', 'total_credits', 'totalCredits'],
  ['median_credits_used', 'median_credits', 'medianCredits'],
];

const INSIGHTS_DURATION_KEYS = ['min', 'mean', 'median', 'p95', 'max'];

function validateInsightMetrics(item, label) {
  if (item.metrics !== undefined && item.metrics !== null && !isPlainRecord(item.metrics)) {
    throw new Error(`Invalid CircleCI Insights metrics for "${label}": expected a plain object.`);
  }
  const metrics = isPlainRecord(item.metrics) ? item.metrics : item;
  for (const aliases of INSIGHTS_METRIC_ALIASES) {
    for (const key of aliases) strictMetricValue(metrics, key, `${label}.${key}`);
  }
  if (
    metrics.duration_metrics !== undefined &&
    metrics.duration_metrics !== null &&
    !isPlainRecord(metrics.duration_metrics)
  ) {
    throw new Error(`Invalid CircleCI Insights duration metrics for "${label}": expected a plain object.`);
  }
  if (isPlainRecord(metrics.duration_metrics)) {
    for (const key of INSIGHTS_DURATION_KEYS) {
      strictMetricValue(metrics.duration_metrics, key, `${label}.duration_metrics.${key}`);
    }
  }
  for (const key of INSIGHTS_DURATION_KEYS) {
    strictMetricValue(metrics, `${key}_duration`, `${label}.${key}_duration`);
    strictMetricValue(metrics, `duration_${key}`, `${label}.duration_${key}`);
  }
  return metrics;
}

function resolveInsightName(item, keys) {
  let candidate;
  for (const key of keys) {
    if (item[key] !== undefined && item[key] !== null) {
      candidate = item[key];
      break;
    }
  }
  if (typeof candidate !== 'string' || candidate.trim() === '') {
    throw new Error('Invalid CircleCI Insights entry: missing non-empty name.');
  }
  return candidate.trim();
}

function validateInsightItem(item, keys) {
  if (!isPlainRecord(item)) {
    throw new Error('Invalid CircleCI Insights entry: expected a plain object.');
  }
  const name = resolveInsightName(item, keys);
  const metrics = validateInsightMetrics(item, name);
  return { name, metrics, item };
}

function validateInsightJobs(item, workflowName) {
  const lists = [];
  for (const key of ['jobs', 'job_metrics']) {
    if (item[key] === undefined) continue;
    if (!Array.isArray(item[key])) {
      throw new Error(`Invalid CircleCI Insights jobs for "${workflowName}": expected an array.`);
    }
    lists.push(item[key]);
  }
  const validated = [];
  const seen = new Set();
  for (const list of lists) {
    for (const job of list) {
      const entry = validateInsightItem(job, ['name', 'job', 'job_name']);
      if (seen.has(entry.name)) {
        throw new Error(`Duplicate CircleCI Insights entry: ${entry.name}`);
      }
      seen.add(entry.name);
      validated.push(entry);
    }
  }
  return validated;
}

function selectInsightsItems(source) {
  for (const key of ['items', 'workflows', 'data']) {
    if (source[key] === undefined || source[key] === null) continue;
    if (!Array.isArray(source[key])) {
      throw new Error(`Unexpected CircleCI Insights response shape: ${key} must be an array.`);
    }
    return source[key];
  }
  return [];
}

function parseInsightsItem(item, metrics) {
  const totalRuns = numberField(metrics, 'total_runs', 'totalRuns');
  const totalCredits = numberField(metrics, 'total_credits_used', 'total_credits', 'totalCredits');
  return {
    name: item.name,
    totalRuns,
    failedRuns: numberField(metrics, 'failed_runs', 'failedRuns'),
    successRatePct: numberField(metrics, 'success_rate', 'successRate'),
    totalCredits,
    medianCredits: numberField(metrics, 'median_credits_used', 'median_credits', 'medianCredits'),
    avgCreditsPerRun: totalRuns !== null && totalRuns > 0 && totalCredits !== null ? totalCredits / totalRuns : null,
    durationSeconds: {
      min: durationField(metrics, 'min'),
      mean: durationField(metrics, 'mean'),
      median: durationField(metrics, 'median'),
      p95: durationField(metrics, 'p95'),
      max: durationField(metrics, 'max'),
    },
  };
}

export function parseInsights(input) {
  const source = Array.isArray(input) ? { items: input } : isPlainRecord(input) ? input : {};
  const items = selectInsightsItems(source);
  const workflows = new Map();
  const jobs = new Map();
  for (const rawItem of items) {
    const entry = validateInsightItem(rawItem, ['name', 'workflow', 'workflow_name', 'key']);
    if (workflows.has(entry.name)) {
      throw new Error(`Duplicate CircleCI Insights entry: ${entry.name}`);
    }
    workflows.set(entry.name, {
      ...parseInsightsItem({ ...entry.item, name: entry.name }, entry.metrics),
      name: entry.name,
    });
    for (const job of validateInsightJobs(rawItem, entry.name)) {
      if (jobs.has(job.name)) {
        throw new Error(`Duplicate CircleCI Insights entry: ${job.name}`);
      }
      jobs.set(job.name, {
        ...parseInsightsItem({ ...job.item, name: job.name }, job.metrics),
        name: job.name,
      });
    }
  }
  return { available: true, workflows: Object.fromEntries(workflows), jobs: Object.fromEntries(jobs) };
}

function actionDurationSeconds(action) {
  if (!action || typeof action !== 'object') return null;
  if (Number.isFinite(action.run_time_millis)) return action.run_time_millis / 1000;
  return secondsBetween(action.start_time, action.end_time);
}

function stepDurationSeconds(step) {
  if (!step || typeof step !== 'object') return null;
  if (Number.isFinite(step.run_time_millis)) return step.run_time_millis / 1000;
  return secondsBetween(step.start_time ?? step.started_at, step.end_time ?? step.stopped_at);
}

function stepDuration(step) {
  if (!step || typeof step !== 'object') return null;
  const actions = Array.isArray(step.actions) ? step.actions : [];
  let total = 0;
  let found = false;
  for (const action of actions) {
    const duration = actionDurationSeconds(action);
    if (Number.isFinite(duration)) {
      total += duration;
      found = true;
    }
  }
  if (found) return total;
  return stepDurationSeconds(step);
}

function detailSteps(detail) {
  if (!detail || typeof detail !== 'object') return [];
  return Array.isArray(detail.steps) ? detail.steps : [];
}

function setupSecondsFromDetail(detail) {
  let total = 0;
  let found = false;
  for (const step of detailSteps(detail)) {
    const name = String(step?.name ?? step?.step ?? '').toLowerCase();
    if (!/install|setup|restore|cache|deps/.test(name)) continue;
    const actions = Array.isArray(step?.actions) ? step.actions : null;
    if (actions) {
      for (const action of actions) {
        const duration = actionDurationSeconds(action);
        if (Number.isFinite(duration)) {
          total += duration;
          found = true;
        }
      }
    }
  }
  return found ? total : null;
}

function workSecondsFromDetail(detail, totalDuration) {
  const setup = setupSecondsFromDetail(detail);
  if (Number.isFinite(totalDuration) && Number.isFinite(setup)) return Math.max(0, totalDuration - setup);
  let total = 0;
  let found = false;
  for (const step of detailSteps(detail)) {
    const name = String(step?.name ?? step?.step ?? '').toLowerCase();
    if (/install|setup|restore|cache|deps/.test(name)) continue;
    const actions = Array.isArray(step?.actions) ? step.actions : null;
    if (actions) {
      for (const action of actions) {
        const duration = actionDurationSeconds(action);
        if (Number.isFinite(duration)) {
          total += duration;
          found = true;
        }
      }
    }
  }
  return found ? total : null;
}

function workflowDurationSeconds(workflow, jobs) {
  const fromWorkflow = secondsBetween(workflow?.created_at, workflow?.stopped_at);
  if (Number.isFinite(fromWorkflow) && fromWorkflow >= 0) return fromWorkflow;
  const starts = jobs.map((job) => toEpoch(job?.started_at ?? job?.created_at)).filter((value) => value !== null);
  const stops = jobs.map((job) => toEpoch(job?.stopped_at ?? job?.updated_at)).filter((value) => value !== null);
  if (starts.length > 0 && stops.length > 0) return (Math.max(...stops) - Math.min(...starts)) / 1000;
  return null;
}

function aggregateStepMetrics(samples) {
  const valuesByName = new Map();
  for (const sample of samples) {
    for (const step of detailSteps(sample?.job?._detail)) {
      const name = typeof step?.name === 'string' && step.name.length > 0 ? step.name : null;
      if (!name) continue;
      const duration = stepDuration(step);
      if (!Number.isFinite(duration)) continue;
      if (!valuesByName.has(name)) valuesByName.set(name, []);
      valuesByName.get(name).push(duration);
    }
  }
  const steps = {};
  for (const [name, values] of valuesByName) {
    steps[name] = {
      sampleCount: values.length,
      minSeconds: min(values),
      medianSeconds: median(values),
      p95Seconds: p95(values),
      maxSeconds: max(values),
    };
  }
  return steps;
}

function pipelineRevisionValues(pipeline) {
  return [
    pipeline?.vcs?.revision,
    pipeline?.trigger_parameters?.gitlab?.checkout_sha,
    pipeline?.trigger_parameters?.gitlab?.commit_sha,
  ].filter((value) => typeof value === 'string' && value.trim().length > 0);
}

function pipelineRevisionsConflict(pipeline) {
  const values = pipelineRevisionValues(pipeline).map((value) => value.trim().toLowerCase());
  return values.some((value) => value !== values[0]);
}

function pipelineMatchesCanonicalSha(pipeline, sha) {
  const canonical = pipelineSha(pipeline);
  if (typeof canonical !== 'string' || canonical.trim().length === 0) return false;
  if (pipelineRevisionsConflict(pipeline)) return false;
  return canonical.trim().toLowerCase() === String(sha).trim().toLowerCase();
}

function sampledPipelineSummaries(pipelines) {
  const seen = new Set();
  const summaries = [];
  for (const pipeline of Array.isArray(pipelines) ? pipelines : []) {
    const id = pipeline?.id ?? null;
    if (id !== null) {
      if (seen.has(id)) continue;
      seen.add(id);
    }
    summaries.push({
      id,
      number: pipeline?.number ?? null,
      sha: pipelineSha(pipeline),
      ref: pipelineRef(pipeline),
      createdAt: pipeline?.created_at ?? null,
    });
  }
  return summaries;
}

function summarizePipelineRange(pipelines) {
  const entries = (Array.isArray(pipelines) ? pipelines : []).map((pipeline) => ({
    number: numberValue(pipeline?.number),
    createdAt: typeof pipeline?.created_at === 'string' ? pipeline.created_at : null,
    epoch: toEpoch(pipeline?.created_at),
  }));
  if (entries.length === 0) {
    return { oldestNumber: null, newestNumber: null, oldestCreatedAt: null, newestCreatedAt: null };
  }
  const ordered = [...entries].sort((a, b) => {
    const aEpoch = a.epoch ?? Number.POSITIVE_INFINITY;
    const bEpoch = b.epoch ?? Number.POSITIVE_INFINITY;
    if (aEpoch !== bEpoch) return aEpoch - bEpoch;
    return (a.number ?? 0) - (b.number ?? 0);
  });
  const oldest = ordered[0];
  const newest = ordered[ordered.length - 1];
  return {
    oldestNumber: oldest.number,
    newestNumber: newest.number,
    oldestCreatedAt: oldest.createdAt,
    newestCreatedAt: newest.createdAt,
  };
}

function classifyPipelineRunTemperature(jobs) {
  const temperatures = jobs.map((job) => classifyColdWarm(job?._detail ?? job));
  if (temperatures.includes('cold')) return 'cold';
  if (temperatures.includes('warm')) return 'warm';
  return 'unknown';
}

function timeRangesOverlap(a, b) {
  const aStart = toEpoch(a?.workflow?.created_at ?? a?.pipeline?.created_at);
  const aStop = toEpoch(a?.workflow?.stopped_at);
  const bStart = toEpoch(b?.workflow?.created_at ?? b?.pipeline?.created_at);
  const bStop = toEpoch(b?.workflow?.stopped_at);
  if (aStart === null || bStart === null) return false;
  const aEnd = Number.isFinite(aStop) ? aStop : aStart + (Number.isFinite(a?.durationSec) ? a.durationSec * 1000 : 0);
  const bEnd = Number.isFinite(bStop) ? bStop : bStart + (Number.isFinite(b?.durationSec) ? b.durationSec * 1000 : 0);
  return aStart <= bEnd && bStart <= aEnd;
}

function normalizeBranch(branch) {
  const value = String(branch ?? '').trim();
  return value.startsWith('refs/heads/') ? value.slice('refs/heads/'.length) : value;
}

function overlappingSummary(pipelineRuns) {
  const byBranch = {};
  for (const run of pipelineRuns) {
    const branch = normalizeBranch(pipelineRef(run.pipeline));
    if (branch.length === 0) continue;
    if (EXCLUDED_OVERLAP_BRANCHES.has(branch.toLowerCase())) continue;
    if (!byBranch[branch]) byBranch[branch] = [];
    byBranch[branch].push(run);
  }
  const overlappingRuns = new Set();
  let pairs = 0;
  for (const runs of Object.values(byBranch)) {
    for (let i = 0; i < runs.length; i += 1) {
      for (let j = i + 1; j < runs.length; j += 1) {
        if (timeRangesOverlap(runs[i], runs[j])) {
          pairs += 1;
          overlappingRuns.add(runs[i]);
          overlappingRuns.add(runs[j]);
        }
      }
    }
  }
  const featureRuns = Object.values(byBranch).flat();
  const count = overlappingRuns.size;
  const percentage = featureRuns.length > 0 ? (count / featureRuns.length) * 100 : 0;
  return {
    featurePipelineCount: featureRuns.length,
    overlappingPipelineCount: count,
    overlappingPercentage: percentage,
    overlappingPairs: pairs,
  };
}

function hasJobNumber(job) {
  const value = Number(job?.job_number);
  return Number.isInteger(value) && value > 0;
}

async function attachJobDetails(jobs, slug, token, includeSteps) {
  await Promise.all(
    jobs.map(async (job) => {
      const needsDetail = includeSteps ? hasJobNumber(job) : isFailedJob(job) && job?.name !== 'no-op' && hasJobNumber(job);
      if (!needsDetail) return;
      try {
        job._detail = await fetchJobDetail(job.project_slug || slug, job.job_number, token);
      } catch {
        job._detail = null;
      }
    }),
  );
}

async function mapWithConcurrency(items, limit, worker) {
  let index = 0;
  const runners = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (index < items.length) {
      const current = index;
      index += 1;
      await worker(items[current]);
    }
  });
  await Promise.all(runners);
}

async function hydrateCacheOutputs(jobs) {
  const targets = [];
  for (const job of jobs) {
    for (const step of detailSteps(job?._detail)) {
      if (!/^restore\b/i.test(String(step?.name ?? ''))) continue;
      const actions = Array.isArray(step?.actions) ? step.actions : [];
      for (const action of actions) {
        if (typeof action?.output === 'string' || typeof action?.message === 'string') continue;
        if (typeof action?.output_url === 'string' && action.output_url.startsWith('https://')) targets.push(action);
      }
    }
  }
  await mapWithConcurrency(targets, CACHE_FETCH_CONCURRENCY, async (action) => {
    try {
      action.output = parseActionOutput(await fetchText(action.output_url, null));
    } catch {
      action.output = '';
    }
  });
}

function mergeInsightsJobs(jobsByWorkflow) {
  const merged = {};
  for (const workflowName of Object.keys(jobsByWorkflow).sort()) {
    const jobs = jobsByWorkflow[workflowName] ?? {};
    for (const jobName of Object.keys(jobs)) {
      const metrics = jobs[jobName];
      const existing = merged[jobName];
      if (!existing) {
        merged[jobName] = { ...metrics };
        continue;
      }
      const totalRuns = sumField(existing.totalRuns, metrics.totalRuns);
      const failedRuns = sumField(existing.failedRuns, metrics.failedRuns);
      const totalCredits = sumField(existing.totalCredits, metrics.totalCredits);
      merged[jobName] = {
        name: jobName,
        totalRuns,
        failedRuns,
        successRatePct: null,
        totalCredits,
        medianCredits: null,
        avgCreditsPerRun:
          totalRuns !== null && totalRuns > 0 && totalCredits !== null ? totalCredits / totalRuns : null,
        durationSeconds: { min: null, mean: null, median: null, p95: null, max: null },
      };
    }
  }
  return merged;
}

async function fetchInsightsItems(baseUrl, token, branch) {
  const items = [];
  let pageToken = null;
  let pages = 0;
  do {
    const params = new URLSearchParams();
    if (branch) params.set('branch', branch);
    else params.set('all-branches', 'true');
    if (pageToken) params.set('page-token', pageToken);
    const page = await fetchJson(`${baseUrl}?${params.toString()}`, token);
    if (!page || typeof page !== 'object' || Array.isArray(page) || !Array.isArray(page.items)) {
      throw new Error('Unexpected CircleCI Insights response shape: missing items array.');
    }
    if (page.next_page_token !== undefined && page.next_page_token !== null && typeof page.next_page_token !== 'string') {
      throw new Error('Unexpected CircleCI Insights response shape: invalid next_page_token.');
    }
    items.push(...page.items);
    pageToken = page.next_page_token || null;
    pages += 1;
    if (pages > MAX_PAGES) throw new Error('CircleCI Insights pagination exceeded the safety limit.');
  } while (pageToken);
  return items;
}

async function loadInsights(slugPath, token, branch, workflowNames) {
  const allBranches = !branch;
  try {
    const workflowItems = await fetchInsightsItems(`${CIRCLE_API_V2}insights/${slugPath}/workflows`, token, branch);
    const parsed = parseInsights({ items: workflowItems });
    const jobsByWorkflow = {};
    const jobErrorsByWorkflow = {};
    await Promise.all(
      workflowNames.map(async (name) => {
        try {
          const jobItems = await fetchInsightsItems(
            `${CIRCLE_API_V2}insights/${slugPath}/workflows/${encodeURIComponent(name)}/jobs`,
            token,
            branch,
          );
          const jobParsed = parseInsights({ items: jobItems });
          jobsByWorkflow[name] =
            Object.keys(jobParsed.jobs).length > 0 ? jobParsed.jobs : jobParsed.workflows;
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          jobErrorsByWorkflow[name] = redactSecrets(message, [token]);
        }
      }),
    );
    const incompleteWorkflows = Object.keys(jobErrorsByWorkflow).sort();
    const jobsComplete = incompleteWorkflows.length === 0;
    return {
      available: true,
      coverage: jobsComplete ? 'complete' : 'partial',
      jobsComplete,
      error: null,
      allBranches,
      workflows: parsed.workflows,
      jobsByWorkflow,
      jobs: jobsComplete ? mergeInsightsJobs(jobsByWorkflow) : {},
      incompleteWorkflows,
      jobErrorsByWorkflow: Object.fromEntries(
        incompleteWorkflows.map((name) => [name, jobErrorsByWorkflow[name]]),
      ),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return {
      available: false,
      coverage: 'unavailable',
      jobsComplete: false,
      error: redactSecrets(message, [token]),
      allBranches,
      workflows: {},
      jobsByWorkflow: {},
      jobs: {},
      incompleteWorkflows: [],
      jobErrorsByWorkflow: {},
    };
  }
}

function temperatureBucket(runs, temperature) {
  const bucketRuns = runs.filter((run) => run.temperature === temperature);
  const greenDurations = bucketRuns
    .filter((run) => run.green)
    .map((run) => run.durationSec)
    .filter((value) => Number.isFinite(value));
  return {
    totalCount: bucketRuns.length,
    greenCount: bucketRuns.filter((run) => run.green).length,
    medianDurationSeconds: median(greenDurations),
    p95DurationSeconds: p95(greenDurations),
  };
}

export async function collectTimings(input = {}, ...rest) {
  const options =
    typeof input === 'string'
      ? { projectSlug: input, token: rest[0], ...(rest[1] && typeof rest[1] === 'object' ? rest[1] : {}) }
      : input && typeof input === 'object'
        ? input
        : {};
  const slug = options.projectSlug ?? options.slug ?? options.project_slug;
  const token = options.token;
  const limit = positiveLimit(options.limit, 60);
  const branch = typeof options.branch === 'string' && options.branch.length > 0 ? options.branch : null;
  const sha = typeof options.sha === 'string' && options.sha.length > 0 ? options.sha : null;
  const includeSteps = Boolean(options.includeSteps ?? options.include_steps ?? false);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const slugPath = encodeProjectSlugPath(slug);
    const fetchedPipelines = await fetchProjectPipelines(slug, token, { branch: branch ?? undefined, limit });
    const pipelines = sha
      ? fetchedPipelines.filter((pipeline) => pipelineMatchesCanonicalSha(pipeline, sha))
      : fetchedPipelines;
    if (sha && pipelines.length === 0) {
      throw new Error(`No CircleCI pipeline matches SHA ${sha} within the last ${limit} fetched pipelines.`);
    }
    const pipelineRuns = [];
    for (const pipeline of pipelines) {
      const workflows = await fetchWorkflowsForPipeline(pipeline.id, token);
      for (const workflow of workflows) {
        const jobs = await fetchAllWorkflowJobs(workflow.id, token);
        await attachJobDetails(jobs, slug, token, includeSteps);
        if (includeSteps) await hydrateCacheOutputs(jobs);
        pipelineRuns.push({ pipeline, workflow, jobs });
      }
    }

    const workflowNames = [...new Set(pipelineRuns.map((run) => run.workflow?.name).filter(Boolean))];
    const insights = await loadInsights(slugPath, token, branch, workflowNames);

    const workflowRunsByName = {};
    for (const run of pipelineRuns) {
      const name = run.workflow?.name ?? 'unknown';
      if (!workflowRunsByName[name]) workflowRunsByName[name] = [];
      const durationSec = workflowDurationSeconds(run.workflow, run.jobs);
      const queueSecs = run.jobs
        .map((job) => queueWaitSeconds(job, run.workflow))
        .filter((value) => Number.isFinite(value));
      const status = String(run.workflow?.status ?? '').toLowerCase();
      const green = status === 'success';
      const failed = ['failed', 'failing', 'error', 'timed_out'].includes(status);
      const temperature = includeSteps ? classifyPipelineRunTemperature(run.jobs) : 'unknown';
      workflowRunsByName[name].push({
        pipeline: run.pipeline,
        workflow: run.workflow,
        jobs: run.jobs,
        durationSec,
        queueSecs,
        status,
        green,
        failed,
        temperature,
      });
    }

    const workflowMetrics = {};
    for (const [name, runs] of Object.entries(workflowRunsByName)) {
      const totalRuns = runs.length;
      const greenRuns = runs.filter((run) => run.green).length;
      const failedRuns = runs.filter((run) => run.failed).length;
      const otherRuns = totalRuns - greenRuns - failedRuns;
      const greenDurations = runs
        .filter((run) => run.green)
        .map((run) => run.durationSec)
        .filter((value) => Number.isFinite(value));
      const allJobQueueValues = runs.flatMap((run) => run.queueSecs);
      const perWorkflowQueueValues = runs.map((run) => median(run.queueSecs)).filter((value) => Number.isFinite(value));
      workflowMetrics[name] = {
        name,
        totalRuns,
        greenRuns,
        failedRuns,
        otherRuns,
        failureRatePct: totalRuns > 0 ? (failedRuns / totalRuns) * 100 : 0,
        durationSeconds: {
          min: min(greenDurations),
          median: median(greenDurations),
          p95: p95(greenDurations),
          max: max(greenDurations),
          sampleCount: greenDurations.length,
        },
        cold: temperatureBucket(runs, 'cold'),
        warm: temperatureBucket(runs, 'warm'),
        unknown: temperatureBucket(runs, 'unknown'),
        queueSeconds: {
          perJob: {
            median: median(allJobQueueValues),
            p95: p95(allJobQueueValues),
            min: min(allJobQueueValues),
            max: max(allJobQueueValues),
            sampleCount: allJobQueueValues.length,
          },
          perWorkflow: {
            median: median(perWorkflowQueueValues),
            p95: p95(perWorkflowQueueValues),
            min: min(perWorkflowQueueValues),
            max: max(perWorkflowQueueValues),
            sampleCount: perWorkflowQueueValues.length,
          },
        },
        insights: insights.workflows?.[name] ?? null,
      };
    }

    const jobRunsByName = {};
    for (const run of pipelineRuns) {
      for (const job of run.jobs) {
        const name = job?.name ?? 'unknown';
        if (!jobRunsByName[name]) jobRunsByName[name] = [];
        const duration = secondsBetween(job?.started_at, job?.stopped_at);
        const queue = queueWaitSeconds(job, run.workflow);
        const setup = includeSteps ? setupSecondsFromDetail(job?._detail) : null;
        const work = includeSteps ? workSecondsFromDetail(job?._detail, duration) : null;
        jobRunsByName[name].push({
          job,
          run,
          duration,
          queue,
          setup,
          work,
          green: String(job?.status ?? '').toLowerCase() === 'success',
          temperature: includeSteps ? classifyColdWarm(job?._detail ?? job) : 'unknown',
        });
      }
    }

    const jobMetrics = {};
    const insightsJobsComplete = insights.coverage === 'complete';
    for (const [name, samples] of Object.entries(jobRunsByName)) {
      const durations = samples.map((sample) => sample.duration).filter((value) => Number.isFinite(value));
      const greenSamples = samples.filter((sample) => sample.green);
      const latestGreen =
        greenSamples.length > 0
          ? greenSamples.reduce((latest, sample) => {
              const latestTime = toEpoch(latest?.run?.pipeline?.created_at) ?? 0;
              const sampleTime = toEpoch(sample?.run?.pipeline?.created_at) ?? 0;
              return sampleTime >= latestTime ? sample : latest;
            })
          : null;
      const setupValues = samples.map((sample) => sample.setup).filter((value) => Number.isFinite(value));
      const workValues = samples.map((sample) => sample.work).filter((value) => Number.isFinite(value));
      const queueValues = samples.map((sample) => sample.queue).filter((value) => Number.isFinite(value));
      jobMetrics[name] = {
        name,
        sampleCount: samples.length,
        medianDurationSeconds: median(durations),
        p95DurationSeconds: p95(durations),
        minDurationSeconds: min(durations),
        maxDurationSeconds: max(durations),
        latestGreenDurationSeconds: latestGreen ? latestGreen.duration : null,
        setupSeconds: {
          median: median(setupValues),
          p95: p95(setupValues),
          sampleCount: setupValues.length,
        },
        workSeconds: {
          median: median(workValues),
          p95: p95(workValues),
          sampleCount: workValues.length,
        },
        medianQueueWaitSeconds: median(queueValues),
        p95QueueWaitSeconds: p95(queueValues),
        queueSampleCount: queueValues.length,
        insightsMedianCredits: insightsJobsComplete ? (insights.jobs?.[name]?.medianCredits ?? null) : null,
        insightsTotalCredits: insightsJobsComplete ? (insights.jobs?.[name]?.totalCredits ?? null) : null,
        insightsAvgCreditsPerRun: insightsJobsComplete ? (insights.jobs?.[name]?.avgCreditsPerRun ?? null) : null,
        coldSampleCount: samples.filter((sample) => sample.temperature === 'cold').length,
        warmSampleCount: samples.filter((sample) => sample.temperature === 'warm').length,
        unknownSampleCount: samples.filter((sample) => sample.temperature === 'unknown').length,
        steps: includeSteps ? aggregateStepMetrics(samples) : {},
      };
    }

    const failedPipelines = pipelineRuns
      .filter(
        (run) =>
          (run.workflow?.status && String(run.workflow.status).toLowerCase() !== 'success') ||
          run.jobs.some(isFailedJob),
      )
      .map((run) => ({ id: run.pipeline?.id, jobs: run.jobs }));

    return {
      projectSlug: slug,
      branch,
      limit,
      includeSteps,
      sha: sha ?? null,
      pipelinesScanned: pipelines.length,
      workflowsScanned: pipelineRuns.length,
      sampledPipelines: sampledPipelineSummaries(pipelines),
      pipelineRange: summarizePipelineRange(pipelines),
      workflowMetrics,
      jobMetrics,
      overlapping: overlappingSummary(pipelineRuns),
      failureClassification: classifyFailures(failedPipelines),
      insights,
      generatedAt: new Date().toISOString(),
    };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    throw new Error(redactSecrets(message, [token]));
  } finally {
    globalThis.fetch = originalFetch;
  }
}

function formatPipelineRange(range) {
  if (!range) return 'n/a';
  if (
    range.oldestNumber === null &&
    range.newestNumber === null &&
    range.oldestCreatedAt === null &&
    range.newestCreatedAt === null
  ) {
    return 'n/a';
  }
  const oldest = range.oldestNumber ?? 'n/a';
  const newest = range.newestNumber ?? 'n/a';
  const oldestAt = range.oldestCreatedAt ?? 'n/a';
  const newestAt = range.newestCreatedAt ?? 'n/a';
  return `#${oldest} (${oldestAt}) .. #${newest} (${newestAt})`;
}

function distinctSampledShaCount(sampledPipelines) {
  const shas = new Set(
    (Array.isArray(sampledPipelines) ? sampledPipelines : [])
      .map((pipeline) => pipeline?.sha)
      .filter((sha) => typeof sha === 'string' && sha.length > 0),
  );
  return shas.size;
}

export function formatMarkdown(report) {
  if (!report) return '';
  const lines = [];
  lines.push('# CircleCI timing baseline');
  lines.push('');
  lines.push(`- Project: ${report.projectSlug}`);
  lines.push(`- Branch: ${report.branch ?? 'all'}`);
  if (report.sha) lines.push(`- SHA filter: \`${report.sha}\``);
  lines.push(`- Pipelines scanned: ${report.pipelinesScanned}`);
  lines.push(`- Workflows scanned: ${report.workflowsScanned}`);
  lines.push(`- Pipelines range: ${formatPipelineRange(report.pipelineRange)}`);
  lines.push(`- Distinct sampled SHAs: ${distinctSampledShaCount(report.sampledPipelines)}`);
  lines.push(`- Include steps: ${report.includeSteps}`);
  lines.push('');
  lines.push('## Workflows');
  lines.push('');
  for (const workflow of Object.values(report.workflowMetrics ?? {})) {
    lines.push(`### ${workflow.name}`);
    lines.push(
      `- Runs: ${workflow.totalRuns} (green ${workflow.greenRuns}, failed ${workflow.failedRuns}, other ${workflow.otherRuns})`,
    );
    lines.push(`- Failure rate: ${workflow.failureRatePct.toFixed(1)}%`);
    const duration = workflow.durationSeconds;
    lines.push(
      `- Green duration seconds: min ${duration.min ?? 'n/a'}, median ${duration.median ?? 'n/a'}, p95 ${duration.p95 ?? 'n/a'}, max ${duration.max ?? 'n/a'}`,
    );
    lines.push(
      `- Cold runs: ${workflow.cold.totalCount} (green ${workflow.cold.greenCount}), median ${workflow.cold.medianDurationSeconds ?? 'n/a'}s, p95 ${workflow.cold.p95DurationSeconds ?? 'n/a'}s`,
    );
    lines.push(
      `- Warm runs: ${workflow.warm.totalCount} (green ${workflow.warm.greenCount}), median ${workflow.warm.medianDurationSeconds ?? 'n/a'}s, p95 ${workflow.warm.p95DurationSeconds ?? 'n/a'}s`,
    );
    lines.push(
      `- Queue per job seconds: median ${workflow.queueSeconds.perJob.median ?? 'n/a'}, p95 ${workflow.queueSeconds.perJob.p95 ?? 'n/a'}`,
    );
    const wfAvg = workflow.insights?.avgCreditsPerRun;
    lines.push(
      `- Insights credits (distinct from billing): total ${workflow.insights?.totalCredits ?? 'n/a'}, median ${workflow.insights?.medianCredits ?? 'n/a'}, avg/run ${Number.isFinite(wfAvg) ? wfAvg.toFixed(1) : 'n/a'}`,
    );
    lines.push('');
  }
  lines.push('## Jobs');
  lines.push('');
  for (const job of Object.values(report.jobMetrics ?? {})) {
    lines.push(`### ${job.name}`);
    lines.push(`- Samples: ${job.sampleCount}`);
    lines.push(`- Median duration: ${job.medianDurationSeconds ?? 'n/a'}s`);
    lines.push(`- Latest green duration: ${job.latestGreenDurationSeconds ?? 'n/a'}s`);
    lines.push(`- Median queue wait: ${job.medianQueueWaitSeconds ?? 'n/a'}s`);
    if (report.includeSteps) {
      lines.push(`- Median setup: ${job.setupSeconds.median ?? 'n/a'}s`);
      lines.push(`- Median work: ${job.workSeconds.median ?? 'n/a'}s`);
      if (Object.keys(job.steps ?? {}).length > 0) {
        lines.push('- Steps:');
        for (const [stepName, step] of Object.entries(job.steps)) {
          lines.push(
            `  - \`${stepName}\`: samples ${step.sampleCount}, median ${step.medianSeconds ?? 'n/a'}s, p95 ${step.p95Seconds ?? 'n/a'}s`,
          );
        }
      }
    }
    const jobAvg = job.insightsAvgCreditsPerRun;
    if (report.insights?.coverage === 'partial') {
      lines.push('- Insights credits (distinct from billing): n/a (incomplete Insights coverage)');
    } else {
      lines.push(
        `- Insights credits (distinct from billing): total ${job.insightsTotalCredits ?? 'n/a'}, median ${job.insightsMedianCredits ?? 'n/a'}, avg/run ${Number.isFinite(jobAvg) ? jobAvg.toFixed(1) : 'n/a'}`,
      );
    }
    lines.push('');
  }
  lines.push('## Overlapping same-branch pipelines');
  lines.push('');
  lines.push(`- Feature pipelines: ${report.overlapping.featurePipelineCount}`);
  lines.push(`- Overlapping pipelines: ${report.overlapping.overlappingPipelineCount}`);
  lines.push(`- Overlap percentage: ${report.overlapping.overlappingPercentage.toFixed(1)}%`);
  lines.push('');
  lines.push('## Failure classification');
  lines.push('');
  lines.push(
    `- Unique failed pipelines: ${report.failureClassification.uniqueFailedPipelines} (from ${report.failureClassification.failedWorkflowRuns} failed workflow runs)`,
  );
  lines.push(`- Raw failed jobs: ${report.failureClassification.rawFailedJobs}`);
  for (const category of Object.keys(report.failureClassification.categories)) {
    const entry = report.failureClassification.categories[category];
    lines.push(`- ${category}: ${entry.uniquePipelines} unique pipelines, ${entry.rawJobs} raw jobs`);
  }
  lines.push('');
  lines.push('## Insights');
  lines.push('');
  lines.push(`- Available: ${report.insights.available}`);
  lines.push(
    `- Coverage: ${report.insights.coverage ?? (report.insights.available ? 'complete' : 'unavailable')}`,
  );
  lines.push(`- All branches: ${report.insights.allBranches}`);
  lines.push('- Note: CircleCI Insights metrics are separate from authoritative CircleCI billing records.');
  if (!report.insights.available) {
    lines.push(`- Error: ${report.insights.error ?? 'unknown'}`);
  }
  if (report.insights.coverage === 'partial') {
    lines.push('- Combined cross-workflow job credit totals: withheld (incomplete Insights coverage)');
    if (Array.isArray(report.insights.incompleteWorkflows) && report.insights.incompleteWorkflows.length > 0) {
      lines.push(`- Incomplete workflows: ${report.insights.incompleteWorkflows.join(', ')}`);
    }
    const jobErrors = report.insights.jobErrorsByWorkflow ?? {};
    const errorWorkflows = Object.keys(jobErrors);
    if (errorWorkflows.length > 0) {
      lines.push('- Job errors by workflow:');
      for (const name of errorWorkflows) {
        lines.push(`  - ${name}: ${redactSecrets(jobErrors[name])}`);
      }
    }
  }
  lines.push('');
  return lines.join('\n');
}

function parseCliArgs(argv) {
  const { values } = parseArgs({
    args: argv,
    options: {
      'project-slug': { type: 'string' },
      limit: { type: 'string', default: '60' },
      branch: { type: 'string' },
      sha: { type: 'string' },
      'env-file': { type: 'string' },
      json: { type: 'boolean', default: false },
      markdown: { type: 'boolean', default: false },
      out: { type: 'string' },
      'include-steps': { type: 'boolean', default: false },
      help: { type: 'boolean', default: false },
    },
    allowPositionals: true,
  });
  return values;
}

export async function main(argv = process.argv.slice(2), overrides = {}) {
  const values = parseCliArgs(Array.isArray(argv) ? argv : process.argv.slice(2));
  if (values.help) {
    return {
      exitCode: 0,
      output:
        'node scripts/ci/collect-timings.mjs [--project-slug <slug>] [--limit <N>] [--branch <name>] [--sha <sha>] [--env-file <path>] [--json] [--markdown] [--out <path>] [--include-steps] [--help]',
      report: null,
    };
  }
  const env = overrides.env ?? process.env;
  const cwd = overrides.cwd ?? process.cwd();
  const config = discoverCircleConfig(env, {
    cwd,
    envFile: values['env-file'],
    projectSlug: values['project-slug'],
  });
  if (!config.token) {
    const output =
      'CircleCI timings collection failed: CIRCLE_TOKEN is missing from process environment and .env.dev.';
    return { exitCode: 2, output, report: null };
  }
  const slug = values['project-slug'] || config.projectSlug;
  if (!slug) {
    const output =
      'CircleCI timings collection failed: project slug is required (--project-slug or CIRCLE_PROJECT_SLUG).';
    return { exitCode: 2, output: redactSecrets(output, [config.token]), report: null };
  }
  let report;
  try {
    report = await collectTimings({
      projectSlug: slug,
      token: config.token,
      limit: positiveLimit(values.limit, 60),
      branch: values.branch ?? null,
      sha: values.sha ?? null,
      includeSteps: Boolean(values['include-steps']),
      fetchImpl: overrides.fetchImpl ?? globalThis.fetch,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const output = `CircleCI timings collection failed: ${message}`;
    return { exitCode: 1, output: redactSecrets(output, [config.token]), report: null };
  }
  const markdown = formatMarkdown(report);
  const json = JSON.stringify(report, null, 2);
  const redactedMarkdown = redactSecrets(markdown, [config.token]);
  const redactedJson = redactSecrets(json, [config.token]);
  const output = values.json ? redactedJson : redactedMarkdown;
  if (values.out) {
    writeFileSync(resolve(cwd, values.out), values.json ? redactedJson : redactedMarkdown, 'utf8');
  }
  return { exitCode: 0, output, report, markdown: redactedMarkdown, json: redactedJson };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = await main(process.argv.slice(2));
  if (result.exitCode === 0) {
    if (result.output) process.stdout.write(`${result.output}\n`);
  } else {
    console.error(result.output);
  }
  process.exitCode = result.exitCode ?? 0;
}
