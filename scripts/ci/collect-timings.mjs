#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import {
  discoverCircleConfig,
  encodeProjectSlugPath,
  pipelineRef,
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
  let uniqueFailedPipelines = 0;
  let rawFailedJobs = 0;
  const failedPipelines = [];
  for (const pipeline of pipelines) {
    const jobs = Array.isArray(pipeline?.jobs)
      ? pipeline.jobs
      : Array.isArray(pipeline?.failedJobs)
        ? pipeline.failedJobs
        : [];
    const failedJobs = jobs.filter(isFailedJob);
    if (failedJobs.length === 0) continue;
    uniqueFailedPipelines += 1;
    rawFailedJobs += failedJobs.length;
    const seen = new Set();
    for (const job of failedJobs) {
      const category = failureCategory(job);
      if (!categories[category]) categories[category] = { uniquePipelines: 0, rawJobs: 0 };
      categories[category].rawJobs += 1;
      seen.add(category);
    }
    for (const category of seen) categories[category].uniquePipelines += 1;
    failedPipelines.push({
      id: pipeline?.id ?? pipeline?.pipelineId ?? pipeline?.pipeline_id ?? null,
      categories: [...seen],
      failedJobCount: failedJobs.length,
    });
  }
  return { uniqueFailedPipelines, rawFailedJobs, failedPipelines, categories };
}

function numberValue(value) {
  if (Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) return Number(value);
  return null;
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

function parseInsightsItem(item) {
  const metrics = item?.metrics && typeof item.metrics === 'object' ? item.metrics : item;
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
  const source = Array.isArray(input) ? { items: input } : input && typeof input === 'object' ? input : {};
  const items = Array.isArray(source.items)
    ? source.items
    : Array.isArray(source.workflows)
      ? source.workflows
      : Array.isArray(source.data)
        ? source.data
        : [];
  const workflows = {};
  const jobs = {};
  for (const item of items) {
    if (!item || typeof item !== 'object') continue;
    const name = item.name ?? item.workflow ?? item.workflow_name ?? item.key;
    if (typeof name !== 'string' || name.length === 0) continue;
    workflows[name] = { ...parseInsightsItem({ ...item, name }), name };
    const jobItems = Array.isArray(item.jobs) ? item.jobs : Array.isArray(item.job_metrics) ? item.job_metrics : [];
    for (const job of jobItems) {
      if (!job || typeof job !== 'object') continue;
      const jobName = job.name ?? job.job ?? job.job_name;
      if (typeof jobName !== 'string' || jobName.length === 0) continue;
      jobs[jobName] = { ...parseInsightsItem({ ...job, name: jobName }), name: jobName };
    }
  }
  return { available: true, workflows, jobs };
}

function actionDurationSeconds(action) {
  if (!action || typeof action !== 'object') return null;
  if (Number.isFinite(action.run_time_millis)) return action.run_time_millis / 1000;
  return secondsBetween(action.start_time, action.end_time);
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

async function loadInsights(slugPath, token, branch, workflowNames) {
  const query = branch ? `?branch=${encodeURIComponent(branch)}` : '?all-branches=true';
  const allBranches = !branch;
  try {
    const payload = await fetchJson(`${CIRCLE_API_V2}insights/${slugPath}/workflows${query}`, token);
    const parsed = parseInsights(payload);
    const jobMetrics = {};
    await Promise.all(
      workflowNames.map(async (name) => {
        try {
          const jobPayload = await fetchJson(
            `${CIRCLE_API_V2}insights/${slugPath}/workflows/${encodeURIComponent(name)}/jobs${query}`,
            token,
          );
          const jobParsed = parseInsights(jobPayload);
          const endpointJobs =
            Object.keys(jobParsed.jobs).length > 0 ? jobParsed.jobs : jobParsed.workflows;
          Object.assign(jobMetrics, endpointJobs);
        } catch {}
      }),
    );
    return {
      available: true,
      error: null,
      allBranches,
      workflows: parsed.workflows,
      jobs: { ...parsed.jobs, ...jobMetrics },
    };
  } catch (error) {
    return {
      available: false,
      error: error instanceof Error ? error.message : String(error),
      allBranches,
      workflows: {},
      jobs: {},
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
  const includeSteps = Boolean(options.includeSteps ?? options.include_steps ?? false);
  const fetchImpl = options.fetchImpl ?? globalThis.fetch;
  const originalFetch = globalThis.fetch;
  globalThis.fetch = fetchImpl;
  try {
    const slugPath = encodeProjectSlugPath(slug);
    const pipelines = await fetchProjectPipelines(slug, token, { branch: branch ?? undefined, limit });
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
        insightsMedianCredits: insights.jobs?.[name]?.medianCredits ?? null,
        insightsTotalCredits: insights.jobs?.[name]?.totalCredits ?? null,
        insightsAvgCreditsPerRun: insights.jobs?.[name]?.avgCreditsPerRun ?? null,
        coldSampleCount: samples.filter((sample) => sample.temperature === 'cold').length,
        warmSampleCount: samples.filter((sample) => sample.temperature === 'warm').length,
        unknownSampleCount: samples.filter((sample) => sample.temperature === 'unknown').length,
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
      pipelinesScanned: pipelines.length,
      workflowsScanned: pipelineRuns.length,
      workflowMetrics,
      jobMetrics,
      overlapping: overlappingSummary(pipelineRuns),
      failureClassification: classifyFailures(failedPipelines),
      insights,
      generatedAt: new Date().toISOString(),
    };
  } finally {
    globalThis.fetch = originalFetch;
  }
}

export function formatMarkdown(report) {
  if (!report) return '';
  const lines = [];
  lines.push('# CircleCI timing baseline');
  lines.push('');
  lines.push(`- Project: ${report.projectSlug}`);
  lines.push(`- Branch: ${report.branch ?? 'all'}`);
  lines.push(`- Pipelines scanned: ${report.pipelinesScanned}`);
  lines.push(`- Workflows scanned: ${report.workflowsScanned}`);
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
    }
    const jobAvg = job.insightsAvgCreditsPerRun;
    lines.push(
      `- Insights credits (distinct from billing): total ${job.insightsTotalCredits ?? 'n/a'}, median ${job.insightsMedianCredits ?? 'n/a'}, avg/run ${Number.isFinite(jobAvg) ? jobAvg.toFixed(1) : 'n/a'}`,
    );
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
  lines.push(`- Unique failed pipelines: ${report.failureClassification.uniqueFailedPipelines}`);
  lines.push(`- Raw failed jobs: ${report.failureClassification.rawFailedJobs}`);
  for (const category of Object.keys(report.failureClassification.categories)) {
    const entry = report.failureClassification.categories[category];
    lines.push(`- ${category}: ${entry.uniquePipelines} unique pipelines, ${entry.rawJobs} raw jobs`);
  }
  lines.push('');
  lines.push('## Insights');
  lines.push('');
  lines.push(`- Available: ${report.insights.available}`);
  lines.push(`- All branches: ${report.insights.allBranches}`);
  lines.push('- Note: CircleCI Insights metrics are separate from authoritative CircleCI billing records.');
  if (!report.insights.available) {
    lines.push(`- Error: ${report.insights.error ?? 'unknown'}`);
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
        'node scripts/ci/collect-timings.mjs [--project-slug <slug>] [--limit <N>] [--branch <name>] [--env-file <path>] [--json] [--markdown] [--out <path>] [--include-steps] [--help]',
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
