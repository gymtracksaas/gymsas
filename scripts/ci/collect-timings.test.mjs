import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  main,
  collectTimings,
  percentile,
  median,
  p95,
  min,
  max,
  queueWaitSeconds,
  classifyColdWarm,
  failureCategory,
  classifyFailures,
  parseInsights,
  formatMarkdown,
} from './collect-timings.mjs';

function response(status, body) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  };
}

function pipeline(id, branch, createdAt, stoppedAt) {
  return {
    pipeline: { id, created_at: createdAt, vcs: { revision: 'a'.repeat(40), branch } },
    workflow: {
      id: `workflow-${id}`,
      name: 'pilot-validation',
      status: 'success',
      created_at: createdAt,
      stopped_at: stoppedAt,
      pipeline_id: id,
    },
  };
}

const INSIGHTS_ROOT = '/insights/circleci/org/repo/workflows';

async function collectWithInsights(insightsHandler, options = {}) {
  const pipelineEntry = {
    id: 'p1',
    number: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    vcs: { revision: 'a'.repeat(40), branch: 'main' },
  };
  const workflows = [
    {
      id: 'wf-a',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-01T00:00:00.000Z',
      stopped_at: '2026-01-01T00:01:00.000Z',
      pipeline_id: 'p1',
    },
    {
      id: 'wf-b',
      name: 'protected-branch-validation',
      status: 'success',
      created_at: '2026-01-01T00:02:00.000Z',
      stopped_at: '2026-01-01T00:03:00.000Z',
      pipeline_id: 'p1',
    },
  ];
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [pipelineEntry], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: workflows, next_page_token: null });
    }
    if (value.includes('/workflow/wf-a/job') || value.includes('/workflow/wf-b/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/')) return insightsHandler(value);
    throw new Error(`unexpected url ${value}`);
  };
  return collectTimings({
    projectSlug: 'circleci/org/repo',
    token: options.token ?? 'token',
    limit: 1,
    fetchImpl,
  });
}

test('percentile calculations', () => {
  const values = [1, 2, 3, 4, 5];
  assert.equal(percentile(values, 0), 1);
  assert.equal(percentile(values, 50), 3);
  assert.equal(percentile(values, 95), 5);
  assert.equal(percentile(values, 100), 5);
  assert.equal(median(values), 3);
  assert.equal(p95([1, 2, 3, 4, 5, 6, 7, 8, 9, 10]), 10);
  assert.equal(min(values), 1);
  assert.equal(max(values), 5);
  assert.equal(percentile([], 50), null);
});

test('queue wait calculation prefers job detail and falls back to workflow creation', () => {
  assert.equal(
    queueWaitSeconds({ queued_at: '2026-01-01T00:00:00.000Z', started_at: '2026-01-01T00:00:30.000Z' }),
    30,
  );
  assert.equal(
    queueWaitSeconds({
      _detail: { queued_at: '2026-01-01T00:00:00.000Z', start_time: '2026-01-01T00:00:05.000Z' },
      queued_at: '2026-01-01T00:00:00.000Z',
      started_at: '2026-01-01T00:00:30.000Z',
    }),
    5,
  );
  assert.equal(queueWaitSeconds({ created_at: '2026-01-01T00:00:00.000Z', started_at: '2026-01-01T00:00:12.500Z' }), 12.5);
  assert.equal(
    queueWaitSeconds(
      { started_at: '2026-01-01T00:00:45.000Z' },
      { created_at: '2026-01-01T00:00:00.000Z' },
    ),
    45,
  );
  assert.equal(
    queueWaitSeconds(
      { dependencies: ['build'], started_at: '2026-01-01T00:00:45.000Z' },
      { created_at: '2026-01-01T00:00:00.000Z' },
    ),
    null,
  );
  assert.equal(queueWaitSeconds({ started_at: '2026-01-01T00:00:00.000Z' }), null);
});

test('cold warm classification matches real CircleCI cache messages', () => {
  const warm = classifyColdWarm({
    steps: [
      { name: 'Restore pnpm store', actions: [{ output: 'Found a cache from job 12345' }] },
      { name: 'Restore chromium', actions: [{ message: 'cache hit' }] },
    ],
  });
  assert.equal(warm, 'warm');
  const cold = classifyColdWarm({
    steps: [{ name: 'Restore pnpm store', actions: [{ output: 'No cache is found for key: pnpm-store-abc' }] }],
  });
  assert.equal(cold, 'cold');
  assert.equal(classifyColdWarm({ steps: [{ name: 'Run tests' }] }), 'unknown');
});

test('api validation jobs never classify as browser end-to-end', () => {
  assert.equal(failureCategory({ name: 'api-e2e-validation', status: 'failed' }), 'api-tests');
  assert.equal(failureCategory({ name: 'api-unit-validation', status: 'failed' }), 'api-tests');
  assert.equal(failureCategory({ name: 'member-browser-validation', status: 'failed' }), 'browser-e2e');
  const result = classifyFailures([
    {
      id: 'pipeline-1',
      jobs: [
        { name: 'web-validation', status: 'failed' },
        { name: 'api-e2e-validation', status: 'failed' },
        { name: 'delivery-validation', status: 'failed' },
      ],
    },
    { id: 'pipeline-2', jobs: [{ name: 'web-validation', status: 'failed' }] },
  ]);
  assert.equal(result.uniqueFailedPipelines, 2);
  assert.equal(result.rawFailedJobs, 4);
  assert.equal(result.categories['web-unit'].uniquePipelines, 2);
  assert.equal(result.categories['web-unit'].rawJobs, 2);
  assert.equal(result.categories['api-tests'].uniquePipelines, 1);
  assert.equal(result.categories['api-tests'].rawJobs, 1);
  assert.equal(result.categories['browser-e2e'].rawJobs, 0);
  assert.equal(result.categories['delivery-tests'].uniquePipelines, 1);
});

test('failed step inspection classifies a lockfile failure across seven jobs as deps install', () => {
  const names = ['delivery-validation', 'db-validation', 'web-validation'];
  const jobs = Array.from({ length: 7 }, (_, index) => ({
    name: names[index % names.length],
    status: 'failed',
    _detail: {
      steps: [
        {
          name: 'Install frozen application dependencies',
          actions: [{ failed: true, output: 'ERR_PNPM_OUTDATED_LOCKFILE' }],
        },
      ],
    },
  }));
  const result = classifyFailures([{ id: 'pipeline-1', jobs }]);
  assert.equal(result.uniqueFailedPipelines, 1);
  assert.equal(result.rawFailedJobs, 7);
  assert.equal(result.categories['deps-frozen-install'].uniquePipelines, 1);
  assert.equal(result.categories['deps-frozen-install'].rawJobs, 7);
  assert.equal(result.categories['delivery-tests'].rawJobs, 0);
  assert.equal(result.categories['db-tests'].rawJobs, 0);
  assert.equal(
    failureCategory({
      name: 'delivery-validation',
      _detail: { steps: [{ name: 'Typecheck API', actions: [{ failed: true }] }] },
    }),
    'lint/typecheck',
  );
  assert.equal(
    failureCategory({ name: 'api-unit-validation', status: 'failed', step: 'Typecheck API' }),
    'lint/typecheck',
  );
  assert.equal(
    failureCategory({ name: 'delivery-validation', status: 'failed', message: 'ERR_PNPM_OUTDATED_LOCKFILE' }),
    'deps-frozen-install',
  );
  assert.equal(
    failureCategory({
      name: 'api-e2e-validation',
      _detail: { steps: [{ name: 'Install deps', actions: [{ failed: true, output: 'ERR_PNPM_MINIMUM_RELEASE_AGE_VIOLATION' }] }] },
    }),
    'deps-frozen-install',
  );
});

test('deps failure from lockfile text is classified', () => {
  const result = classifyFailures([
    { id: 'p', jobs: [{ name: 'web-validation', status: 'failed', message: 'lockfile mismatch' }] },
  ]);
  assert.equal(result.categories['deps-frozen-install'].rawJobs, 1);
});

test('classifyFailures merges workflows that share a pipeline id', () => {
  const result = classifyFailures([
    { id: 'pipeline-9', jobs: [{ name: 'web-validation', status: 'failed' }] },
    {
      id: 'pipeline-9',
      jobs: [
        { name: 'web-validation', status: 'failed' },
        { name: 'delivery-validation', status: 'failed' },
      ],
    },
  ]);
  assert.equal(result.uniqueFailedPipelines, 1);
  assert.equal(result.failedWorkflowRuns, 2);
  assert.equal(result.rawFailedJobs, 3);
  assert.equal(result.categories['web-unit'].uniquePipelines, 1);
  assert.equal(result.categories['web-unit'].rawJobs, 2);
  assert.equal(result.categories['delivery-tests'].uniquePipelines, 1);
  assert.equal(result.failedPipelines.length, 1);
  assert.equal(result.failedPipelines[0].workflowCount, 2);
  assert.equal(result.failedPipelines[0].failedJobCount, 3);
  assert.deepEqual([...result.failedPipelines[0].categories].sort(), ['delivery-tests', 'web-unit']);

  const distinct = classifyFailures([
    { id: null, jobs: [{ name: 'web-validation', status: 'failed' }] },
    { id: null, jobs: [{ name: 'api-unit-validation', status: 'failed' }] },
  ]);
  assert.equal(distinct.uniqueFailedPipelines, 2);
  assert.equal(distinct.failedWorkflowRuns, 2);

  const markdown = formatMarkdown({
    projectSlug: 'circleci/org/repo',
    branch: null,
    sha: null,
    pipelinesScanned: 0,
    workflowsScanned: 0,
    sampledPipelines: [],
    pipelineRange: { oldestNumber: null, newestNumber: null, oldestCreatedAt: null, newestCreatedAt: null },
    includeSteps: false,
    workflowMetrics: {},
    jobMetrics: {},
    overlapping: { featurePipelineCount: 0, overlappingPipelineCount: 0, overlappingPercentage: 0 },
    failureClassification: result,
    insights: { available: true, allBranches: true, error: null },
  });
  assert.match(markdown, /Unique failed pipelines: 1 \(from 2 failed workflow runs\)/);
  assert.match(markdown, /Pipelines range: n\/a/);
  assert.match(markdown, /Distinct sampled SHAs: 0/);
});

test('insights parsing reads real v2 metrics without duration rescaling', () => {
  const parsed = parseInsights({
    items: [
      {
        name: 'pilot-validation',
        metrics: {
          total_runs: 10,
          failed_runs: 2,
          total_credits_used: 40,
          median_credits_used: 4,
          duration_metrics: { min: 500, mean: 1200, median: 1500, p95: 2400, max: 3000 },
        },
      },
    ],
  });
  const workflow = parsed.workflows['pilot-validation'];
  assert.equal(workflow.totalRuns, 10);
  assert.equal(workflow.failedRuns, 2);
  assert.equal(workflow.medianCredits, 4);
  assert.equal(workflow.avgCreditsPerRun, 4);
  assert.equal(workflow.durationSeconds.median, 1500);
  assert.equal(workflow.durationSeconds.p95, 2400);
  assert.equal(workflow.durationSeconds.max, 3000);
});

test('insights parsing rejects direct workflow arrays', () => {
  assert.throws(() => parseInsights([{ name: 'w', total_runs: 3, failed_runs: 1 }]), /missing items array/);
});

test('collectTimings requests all-branches insights and preserves long durations', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const requested = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    requested.push(value);
    if (value.endsWith('/pipeline')) {
      return response(200, { items: [fixture.pipeline], next_page_token: null });
    }
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            job_number: 1,
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
            queued_at: '2026-01-01T00:00:00.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            metrics: {
              total_runs: 3,
              total_credits_used: 12,
              median_credits_used: 3,
              duration_metrics: { min: 200, mean: 600, median: 600, p95: 900, max: 1000 },
            },
          },
        ],
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows')) {
      return response(200, {
        items: [
          {
            name: 'pilot-validation',
            metrics: {
              total_runs: 4,
              failed_runs: 1,
              total_credits_used: 100,
              median_credits_used: 20,
              duration_metrics: { min: 1500, mean: 1900, median: 1800, p95: 2400, max: 2500 },
            },
          },
          {
            name: 'protected-branch-validation',
            metrics: {
              total_runs: 2,
              total_credits_used: 20,
              median_credits_used: 10,
              duration_metrics: { min: 300, mean: 400, median: 400, p95: 500, max: 600 },
            },
          },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.ok(requested.some((url) => url.endsWith('/insights/circleci/org/repo/workflows?all-branches=true')));
  assert.ok(
    requested.some((url) =>
      url.endsWith('/insights/circleci/org/repo/workflows/pilot-validation/jobs?all-branches=true'),
    ),
  );
  assert.equal(report.insights.workflows['pilot-validation'].durationSeconds.median, 1800);
  assert.equal(report.insights.workflows['pilot-validation'].avgCreditsPerRun, 25);
  assert.equal(report.insights.workflows['protected-branch-validation'].durationSeconds.median, 400);
  assert.equal(report.insights.jobs['web-validation'].durationSeconds.median, 600);
  assert.equal(report.insights.jobs['web-validation'].avgCreditsPerRun, 4);
  assert.equal(report.insights.coverage, 'complete');
  assert.equal(report.insights.jobsComplete, true);
  assert.deepEqual(report.insights.incompleteWorkflows, []);
  assert.deepEqual(report.insights.jobErrorsByWorkflow, {});
  assert.equal(report.jobMetrics['web-validation'].insightsAvgCreditsPerRun, 4);
  assert.match(formatMarkdown(report), /Insights credits \(distinct from billing\)/);
  assert.match(formatMarkdown(report), /- Coverage: complete/);
});

test('missing token fails cleanly', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'collect-timings-'));
  const result = await main(['--limit', '1'], { env: {}, cwd: dir, fetchImpl: async () => response(200, {}) });
  assert.equal(result.exitCode, 2);
  assert.match(result.output, /CIRCLE_TOKEN/);
  rmSync(dir, { recursive: true, force: true });
});

test('redaction removes token from output and file', async (t) => {
  const token = 'super-secret-token-value';
  const dir = mkdtempSync(join(tmpdir(), 'collect-timings-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const envFile = join(dir, '.env.dev');
  writeFileSync(envFile, `CIRCLE_TOKEN=${token}\nCIRCLE_PROJECT_SLUG=circleci/org/repo\n`);
  const fixture = pipeline('p1', 'feature/x', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            job_number: 1,
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
            queued_at: '2026-01-01T00:00:00.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/')) throw new Error(`insights failed ${token}`);
    throw new Error(`unexpected url ${value} ${token}`);
  };
  const outPath = join(dir, 'report.json');
  const result = await main(['--limit', '1', '--env-file', envFile, '--json', '--out', outPath], {
    cwd: dir,
    fetchImpl,
  });
  assert.equal(result.exitCode, 0);
  const fileContent = readFileSync(outPath, 'utf8');
  const combined = `${result.output}\n${fileContent}`;
  assert.ok(!combined.includes(token));
  assert.match(combined, /\[REDACTED\]/);
});

test('collectTimings collects canonical workflow and job metrics', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            job_number: 1,
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
            queued_at: '2026-01-01T00:00:00.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.pipelinesScanned, 1);
  assert.equal(report.workflowMetrics['pilot-validation'].totalRuns, 1);
  assert.equal(report.workflowMetrics['pilot-validation'].greenRuns, 1);
  assert.equal(report.workflowMetrics['pilot-validation'].durationSeconds.median, 60);
  assert.equal(report.jobMetrics['web-validation'].sampleCount, 1);
  assert.equal(report.jobMetrics['web-validation'].medianQueueWaitSeconds, 10);
  assert.equal(report.workflows, undefined);
  assert.equal(report.jobs, undefined);
  assert.equal(report.workflowStats, undefined);
  assert.equal(report.jobStats, undefined);
});

test('include steps hydrates cache output urls without leaking presigned urls', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            job_number: 1,
            project_slug: 'circleci/org/repo',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
          {
            name: 'api-unit-validation',
            status: 'success',
            job_number: 2,
            project_slug: 'circleci/org/repo',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.endsWith('/api/v1.1/project/circleci/org/repo/1')) {
      return response(200, {
        steps: [
          {
            name: 'Restore pnpm store',
            actions: [{ output_url: 'https://example.test/cache-one?token=presigned-jwt' }],
          },
        ],
      });
    }
    if (value.endsWith('/api/v1.1/project/circleci/org/repo/2')) {
      return response(200, {
        steps: [
          {
            name: 'Restore pnpm store',
            actions: [{ output_url: 'https://example.test/cache-two?token=presigned-jwt' }],
          },
        ],
      });
    }
    if (value.startsWith('https://example.test/cache-one')) {
      return response(200, [{ message: 'Found a cache from job 100\n' }]);
    }
    if (value.startsWith('https://example.test/cache-two')) {
      return response(200, [{ message: 'No cache is found for key: pnpm-store-abc\n' }]);
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 1,
    includeSteps: true,
    fetchImpl,
  });
  assert.equal(report.jobMetrics['web-validation'].warmSampleCount, 1);
  assert.equal(report.jobMetrics['api-unit-validation'].coldSampleCount, 1);
  assert.equal(report.workflowMetrics['pilot-validation'].cold.totalCount, 1);
  assert.equal(report.workflowMetrics['pilot-validation'].cold.greenCount, 1);
  const serialized = JSON.stringify(report);
  assert.ok(!serialized.includes('output_url'));
  assert.ok(!serialized.includes('presigned-jwt'));
});

test('overlap excludes refs/heads/develop while counting feature branches', async () => {
  const fixtures = [
    pipeline('p1', 'refs/heads/develop', '2026-01-01T00:00:00.000Z', '2026-01-01T00:10:00.000Z'),
    pipeline('p2', 'refs/heads/develop', '2026-01-01T00:05:00.000Z', '2026-01-01T00:15:00.000Z'),
    pipeline('p3', 'refs/heads/feature/x', '2026-01-01T01:00:00.000Z', '2026-01-01T01:10:00.000Z'),
    pipeline('p4', 'refs/heads/feature/x', '2026-01-01T01:05:00.000Z', '2026-01-01T01:15:00.000Z'),
  ];
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) {
      return response(200, { items: fixtures.map((item) => item.pipeline), next_page_token: null });
    }
    for (const fixture of fixtures) {
      if (value.includes(`/pipeline/${fixture.pipeline.id}/workflow`)) {
        return response(200, { items: [fixture.workflow], next_page_token: null });
      }
      if (value.includes(`/workflow/${fixture.workflow.id}/job`)) {
        return response(200, { items: [], next_page_token: null });
      }
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 10, fetchImpl });
  assert.equal(report.overlapping.featurePipelineCount, 2);
  assert.equal(report.overlapping.overlappingPipelineCount, 2);
});

test('sha filter selects exact revisions and reports sampled pipeline evidence', async () => {
  const older = {
    pipeline: {
      id: 'p-old',
      number: 10,
      created_at: '2026-01-01T00:00:00.000Z',
      vcs: { revision: 'a'.repeat(40), branch: 'main' },
    },
    workflow: {
      id: 'workflow-p-old',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-01T00:00:00.000Z',
      stopped_at: '2026-01-01T00:01:00.000Z',
      pipeline_id: 'p-old',
    },
  };
  const newer = {
    pipeline: {
      id: 'p-new',
      number: 11,
      created_at: '2026-01-02T00:00:00.000Z',
      vcs: { branch: 'main' },
      trigger_parameters: {
        gitlab: { checkout_sha: 'd'.repeat(40), commit_sha: 'd'.repeat(40) },
      },
    },
    workflow: {
      id: 'workflow-p-new',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-02T00:00:00.000Z',
      stopped_at: '2026-01-02T00:01:00.000Z',
      pipeline_id: 'p-new',
    },
  };
  const fixtures = [older, newer];
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) {
      return response(200, { items: fixtures.map((fixture) => fixture.pipeline), next_page_token: null });
    }
    for (const fixture of fixtures) {
      if (value.includes(`/pipeline/${fixture.pipeline.id}/workflow`)) {
        return response(200, { items: [fixture.workflow], next_page_token: null });
      }
      if (value.includes(`/workflow/${fixture.workflow.id}/job`)) {
        return response(200, { items: [], next_page_token: null });
      }
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const target = 'd'.repeat(40);
  const report = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 10,
    sha: target,
    fetchImpl,
  });
  assert.equal(report.sha, target);
  assert.equal(report.pipelinesScanned, 1);
  assert.deepEqual(report.sampledPipelines, [
    { id: 'p-new', number: 11, sha: target, ref: 'main', createdAt: '2026-01-02T00:00:00.000Z' },
  ]);
  assert.deepEqual(report.pipelineRange, {
    oldestNumber: 11,
    newestNumber: 11,
    oldestCreatedAt: '2026-01-02T00:00:00.000Z',
    newestCreatedAt: '2026-01-02T00:00:00.000Z',
  });
  const markdown = formatMarkdown(report);
  assert.ok(markdown.includes(`- SHA filter: \`${target}\``));
  assert.match(markdown, /Pipelines range: #11/);
  assert.match(markdown, /Distinct sampled SHAs: 1/);

  const revisionMatch = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 10,
    sha: 'a'.repeat(40),
    fetchImpl,
  });
  assert.equal(revisionMatch.pipelinesScanned, 1);
  assert.equal(revisionMatch.sampledPipelines[0].id, 'p-old');

  const upperCaseMatch = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 10,
    sha: target.toUpperCase(),
    fetchImpl,
  });
  assert.equal(upperCaseMatch.pipelinesScanned, 1);
  assert.equal(upperCaseMatch.sampledPipelines[0].sha, target);

  await assert.rejects(
    () =>
      collectTimings({
        projectSlug: 'circleci/org/repo',
        token: 'token',
        limit: 10,
        sha: 'e'.repeat(40),
        fetchImpl,
      }),
    /No CircleCI pipeline matches SHA/,
  );
});

test('sha filter rejects pipelines with conflicting revision fields', async () => {
  const vcsConflict = {
    pipeline: {
      id: 'p-vcs-conflict',
      number: 20,
      created_at: '2026-01-03T00:00:00.000Z',
      vcs: { revision: 'b'.repeat(40), branch: 'main' },
      trigger_parameters: { gitlab: { checkout_sha: 'a'.repeat(40) } },
    },
    workflow: {
      id: 'workflow-p-vcs-conflict',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-03T00:00:00.000Z',
      stopped_at: '2026-01-03T00:01:00.000Z',
      pipeline_id: 'p-vcs-conflict',
    },
  };
  const fallbackConflict = {
    pipeline: {
      id: 'p-fallback-conflict',
      number: 21,
      created_at: '2026-01-03T00:02:00.000Z',
      vcs: { branch: 'main' },
      trigger_parameters: {
        gitlab: { checkout_sha: 'b'.repeat(40), commit_sha: 'a'.repeat(40) },
      },
    },
    workflow: {
      id: 'workflow-p-fallback-conflict',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-03T00:02:00.000Z',
      stopped_at: '2026-01-03T00:03:00.000Z',
      pipeline_id: 'p-fallback-conflict',
    },
  };
  const healthy = {
    pipeline: {
      id: 'p-healthy',
      number: 22,
      created_at: '2026-01-03T00:04:00.000Z',
      vcs: { branch: 'main' },
      trigger_parameters: { gitlab: { checkout_sha: 'a'.repeat(40) } },
    },
    workflow: {
      id: 'workflow-p-healthy',
      name: 'pilot-validation',
      status: 'success',
      created_at: '2026-01-03T00:04:00.000Z',
      stopped_at: '2026-01-03T00:05:00.000Z',
      pipeline_id: 'p-healthy',
    },
  };
  const fixtures = [vcsConflict, fallbackConflict, healthy];
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) {
      return response(200, { items: fixtures.map((fixture) => fixture.pipeline), next_page_token: null });
    }
    for (const fixture of fixtures) {
      if (value.includes(`/pipeline/${fixture.pipeline.id}/workflow`)) {
        return response(200, { items: [fixture.workflow], next_page_token: null });
      }
      if (value.includes(`/workflow/${fixture.workflow.id}/job`)) {
        return response(200, { items: [], next_page_token: null });
      }
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const healthyMatch = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 10,
    sha: 'a'.repeat(40),
    fetchImpl,
  });
  assert.equal(healthyMatch.pipelinesScanned, 1);
  assert.deepEqual(healthyMatch.sampledPipelines, [
    { id: 'p-healthy', number: 22, sha: 'a'.repeat(40), ref: 'main', createdAt: '2026-01-03T00:04:00.000Z' },
  ]);
  for (const sha of ['a'.repeat(40), 'b'.repeat(40)]) {
    await assert.rejects(
      () =>
        collectTimings({
          projectSlug: 'circleci/org/repo',
          token: 'token',
          limit: 10,
          sha: sha.toUpperCase(),
          fetchImpl: async (url) => {
            const value = String(url);
            if (value.endsWith('/pipeline')) {
              return response(200, {
                items: [vcsConflict.pipeline, fallbackConflict.pipeline],
                next_page_token: null,
              });
            }
            if (value.includes('/insights/')) return response(200, { items: [] });
            throw new Error(`unexpected url ${value}`);
          },
        }),
      /No CircleCI pipeline matches SHA/,
    );
  }
});

test('include steps reports named per-step timings', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            job_number: 5,
            project_slug: 'circleci/org/repo',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.endsWith('/api/v1.1/project/circleci/org/repo/5')) {
      return response(200, {
        steps: [
          {
            name: 'Install frozen application dependencies',
            actions: [{ run_time_millis: 10000 }],
          },
          { name: 'Typecheck web', actions: [{ run_time_millis: 20000 }] },
          { name: 'Test web', actions: [{ run_time_millis: 30000 }] },
        ],
      });
    }
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'token',
    limit: 1,
    includeSteps: true,
    fetchImpl,
  });
  const steps = report.jobMetrics['web-validation'].steps;
  assert.deepEqual(Object.keys(steps), [
    'Install frozen application dependencies',
    'Typecheck web',
    'Test web',
  ]);
  assert.equal(steps['Install frozen application dependencies'].medianSeconds, 10);
  assert.equal(steps['Typecheck web'].medianSeconds, 20);
  assert.equal(steps['Test web'].medianSeconds, 30);
  assert.equal(steps['Test web'].sampleCount, 1);
  assert.equal(steps['Test web'].minSeconds, 30);
  assert.equal(steps['Test web'].maxSeconds, 30);
  const markdown = formatMarkdown(report);
  assert.match(markdown, /- Steps:/);
  assert.match(markdown, /`Test web`: samples 1, median 30s, p95 30s/);

  const plain = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.deepEqual(plain.jobMetrics['web-validation'].steps, {});
});

test('insights jobs by workflow are preserved and merged deterministically', async () => {
  const pipelineEntry = {
    id: 'p1',
    number: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    vcs: { revision: 'a'.repeat(40), branch: 'main' },
  };
  const pilot = {
    id: 'wf-a',
    name: 'pilot-validation',
    status: 'success',
    created_at: '2026-01-01T00:00:00.000Z',
    stopped_at: '2026-01-01T00:01:00.000Z',
    pipeline_id: 'p1',
  };
  const protectedBranch = {
    id: 'wf-b',
    name: 'protected-branch-validation',
    status: 'success',
    created_at: '2026-01-01T00:02:00.000Z',
    stopped_at: '2026-01-01T00:03:00.000Z',
    pipeline_id: 'p1',
  };
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [pipelineEntry], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [pilot, protectedBranch], next_page_token: null });
    }
    if (value.includes('/workflow/wf-a/job') || value.includes('/workflow/wf-b/job')) {
      return response(200, { items: [], next_page_token: null });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            metrics: {
              total_runs: 2,
              failed_runs: 1,
              total_credits_used: 6,
              median_credits_used: 2,
              duration_metrics: { min: 100, mean: 200, median: 200, p95: 300, max: 400 },
            },
          },
        ],
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/protected-branch-validation/jobs')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            metrics: {
              total_runs: 3,
              failed_runs: 1,
              total_credits_used: 9,
              median_credits_used: 3,
              duration_metrics: { min: 500, mean: 600, median: 600, p95: 700, max: 800 },
            },
          },
        ],
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalRuns, 2);
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].durationSeconds.median, 200);
  assert.equal(report.insights.jobsByWorkflow['protected-branch-validation']['web-validation'].totalRuns, 3);
  const merged = report.insights.jobs['web-validation'];
  assert.equal(merged.totalRuns, 5);
  assert.equal(merged.failedRuns, 2);
  assert.equal(merged.totalCredits, 15);
  assert.equal(merged.avgCreditsPerRun, 3);
  assert.equal(merged.medianCredits, null);
  assert.deepEqual(merged.durationSeconds, { min: null, mean: null, median: null, p95: null, max: null });
});

test('insights job failures mark coverage partial and withhold combined totals', async () => {
  const pipelineEntry = {
    id: 'p1',
    number: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    vcs: { revision: 'a'.repeat(40), branch: 'main' },
  };
  const pilot = {
    id: 'wf-a',
    name: 'pilot-validation',
    status: 'success',
    created_at: '2026-01-01T00:00:00.000Z',
    stopped_at: '2026-01-01T00:01:00.000Z',
    pipeline_id: 'p1',
  };
  const protectedBranch = {
    id: 'wf-b',
    name: 'protected-branch-validation',
    status: 'success',
    created_at: '2026-01-01T00:02:00.000Z',
    stopped_at: '2026-01-01T00:03:00.000Z',
    pipeline_id: 'p1',
  };
  const token = 'super-secret-token-value';
  const signedUrl =
    'https://bucket.s3.amazonaws.com/obj?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeef&X-Amz-Security-Token=sectok';
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [pipelineEntry], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [pilot, protectedBranch], next_page_token: null });
    }
    if (value.includes('/workflow/wf-a/job') || value.includes('/workflow/wf-b/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            metrics: { total_runs: 2, total_credits_used: 6, median_credits_used: 3 },
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/protected-branch-validation/jobs')) {
      throw new Error(`CircleCI API returned HTTP 503 for ${signedUrl} ${token}`);
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
        next_page_token: null,
      });
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token, limit: 1, fetchImpl });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, ['protected-branch-validation']);
  const jobError = report.insights.jobErrorsByWorkflow['protected-branch-validation'];
  assert.ok(jobError);
  assert.match(jobError, /\[REDACTED\]/);
  assert.doesNotMatch(jobError, /super-secret-token-value|deadbeef|AKIAEXAMPLE|sectok/);
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalRuns, 2);
  assert.equal(report.insights.jobsByWorkflow['protected-branch-validation'], undefined);
  assert.deepEqual(report.insights.jobs, {});
  assert.equal(report.insights.workflows['pilot-validation'].totalRuns, 2);
  const job = report.jobMetrics['web-validation'];
  assert.equal(job.insightsTotalCredits, null);
  assert.equal(job.insightsAvgCreditsPerRun, null);
  assert.equal(job.insightsMedianCredits, null);
  const markdown = formatMarkdown(report);
  assert.match(markdown, /- Coverage: partial/);
  assert.match(markdown, /Combined cross-workflow job credit totals: withheld/);
  assert.match(markdown, /Job errors by workflow:/);
  assert.match(markdown, /n\/a \(incomplete Insights coverage\)/);
  assert.doesNotMatch(markdown, /super-secret-token-value|deadbeef|AKIAEXAMPLE|sectok/);
});

test('insights sole workflow job failure reports partial coverage and withholds totals', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) return response(200, { items: [], next_page_token: null });
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      throw new Error('CircleCI API returned HTTP 503.');
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) {
      return response(200, {
        items: [{ name: 'pilot-validation', metrics: { total_runs: 4, total_credits_used: 20 } }],
        next_page_token: null,
      });
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.deepEqual(report.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(report.insights.jobErrorsByWorkflow['pilot-validation'], /HTTP 503/);
  assert.deepEqual(report.insights.jobs, {});
  assert.match(formatMarkdown(report), /- Coverage: partial/);
});

test('malformed workflow insights payload fails closed as unavailable', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/')) return response(200, {});
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.available, false);
  assert.equal(report.insights.coverage, 'unavailable');
  assert.equal(report.insights.jobsComplete, false);
  assert.match(report.insights.error, /missing items array/);
  assert.deepEqual(report.insights.jobs, {});
  assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
  assert.match(formatMarkdown(report), /- Coverage: unavailable/);
});

test('malformed per-workflow job insights fail closed as partial', async () => {
  const pipelineEntry = {
    id: 'p1',
    number: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    vcs: { revision: 'a'.repeat(40), branch: 'main' },
  };
  const pilot = {
    id: 'wf-a',
    name: 'pilot-validation',
    status: 'success',
    created_at: '2026-01-01T00:00:00.000Z',
    stopped_at: '2026-01-01T00:01:00.000Z',
    pipeline_id: 'p1',
  };
  const protectedBranch = {
    id: 'wf-b',
    name: 'protected-branch-validation',
    status: 'success',
    created_at: '2026-01-01T00:02:00.000Z',
    stopped_at: '2026-01-01T00:03:00.000Z',
    pipeline_id: 'p1',
  };
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [pipelineEntry], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [pilot, protectedBranch], next_page_token: null });
    }
    if (value.includes('/workflow/wf-a/job') || value.includes('/workflow/wf-b/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/protected-branch-validation/jobs')) {
      return response(200, {});
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
        next_page_token: null,
      });
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.match(report.insights.jobErrorsByWorkflow['protected-branch-validation'], /missing items array/);
  assert.equal(report.insights.jobsByWorkflow['protected-branch-validation'], undefined);
  assert.deepEqual(report.insights.jobs, {});
  assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
  assert.equal(report.jobMetrics['web-validation'].insightsAvgCreditsPerRun, null);
  assert.equal(report.jobMetrics['web-validation'].insightsMedianCredits, null);
  assert.match(formatMarkdown(report), /- Coverage: partial/);
});

test('malformed sole workflow job insights fail closed as partial', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            status: 'success',
            started_at: '2026-01-01T00:00:10.000Z',
            stopped_at: '2026-01-01T00:00:50.000Z',
          },
        ],
        next_page_token: null,
      });
    }
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      return response(200, {});
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) {
      return response(200, {
        items: [{ name: 'pilot-validation', metrics: { total_runs: 4, total_credits_used: 20 } }],
        next_page_token: null,
      });
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(report.insights.jobErrorsByWorkflow['pilot-validation'], /missing items array/);
  assert.deepEqual(report.insights.jobs, {});
  const job = report.jobMetrics['web-validation'];
  assert.equal(job.insightsTotalCredits, null);
  assert.equal(job.insightsAvgCreditsPerRun, null);
  assert.equal(job.insightsMedianCredits, null);
  assert.match(formatMarkdown(report), /- Coverage: partial/);
});

test('invalid insights next_page_token type fails closed', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const baseFetch = (handlers) => async (url) => {
    const value = String(url);
    if (value.includes('/insights/')) {
      for (const [fragment, body] of handlers) {
        if (value.includes(fragment)) return response(200, body);
      }
      throw new Error(`unexpected insights url ${value}`);
    }
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, { items: [], next_page_token: null });
    }
    throw new Error(`unexpected url ${value}`);
  };

  const workflowsFetch = baseFetch([['/workflows', { items: [], next_page_token: 123 }]]);
  const workflowsReport = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'fake-insights-secret',
    limit: 1,
    fetchImpl: workflowsFetch,
  });
  assert.equal(workflowsReport.insights.available, false);
  assert.equal(workflowsReport.insights.coverage, 'unavailable');
  assert.equal(workflowsReport.insights.jobsComplete, false);
  assert.match(workflowsReport.insights.error, /invalid next_page_token/);

  const jobsFetch = baseFetch([
    ['/workflows/pilot-validation/jobs', { items: [], next_page_token: 123 }],
    [
      '/workflows',
      {
        items: [{ name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
        next_page_token: null,
      },
    ],
  ]);
  const jobsReport = await collectTimings({
    projectSlug: 'circleci/org/repo',
    token: 'fake-insights-secret',
    limit: 1,
    fetchImpl: jobsFetch,
  });
  assert.equal(jobsReport.insights.available, true);
  assert.equal(jobsReport.insights.coverage, 'partial');
  assert.equal(jobsReport.insights.jobsComplete, false);
  assert.deepEqual(jobsReport.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(jobsReport.insights.jobErrorsByWorkflow['pilot-validation'], /invalid next_page_token/);
  assert.deepEqual(jobsReport.insights.jobs, {});
});

test('insights fetches every workflows and workflow jobs page', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const requested = [];
  const fetchImpl = async (url) => {
    const value = String(url);
    requested.push(value);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) return response(200, { items: [], next_page_token: null });
    if (value.includes('/insights/circleci/org/repo/workflows/pilot-validation/jobs')) {
      const pageToken = new URL(value).searchParams.get('page-token');
      if (!pageToken) {
        return response(200, {
          items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
          next_page_token: 'jobs-page-2',
        });
      }
      if (pageToken === 'jobs-page-2') {
        return response(200, {
          items: [{ name: 'api-unit-validation', metrics: { total_runs: 3, total_credits_used: 9 } }],
          next_page_token: null,
        });
      }
      throw new Error(`unexpected jobs page token ${pageToken}`);
    }
    if (value.includes('/insights/circleci/org/repo/workflows?')) {
      const pageToken = new URL(value).searchParams.get('page-token');
      if (!pageToken) {
        return response(200, {
          items: [{ name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
          next_page_token: 'wf-page-2',
        });
      }
      if (pageToken === 'wf-page-2') {
        return response(200, {
          items: [{ name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } }],
          next_page_token: null,
        });
      }
      throw new Error(`unexpected workflows page token ${pageToken}`);
    }
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.ok(requested.some((url) => url.includes('page-token=wf-page-2')));
  assert.ok(requested.some((url) => url.includes('page-token=jobs-page-2')));
  assert.equal(report.insights.coverage, 'complete');
  assert.equal(report.insights.workflows['pilot-validation'].totalRuns, 2);
  assert.equal(report.insights.workflows['protected-branch-validation'].totalRuns, 3);
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalRuns, 2);
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['api-unit-validation'].totalRuns, 3);
  assert.equal(report.insights.jobs['web-validation'].totalRuns, 2);
  assert.equal(report.insights.jobs['api-unit-validation'].totalRuns, 3);
});

test('insights transport errors redact signed url parameters from report and output', async () => {
  const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
  const signedUrl =
    'https://bucket.s3.amazonaws.com/obj?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeef&X-Amz-Security-Token=sectok';
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) {
      return response(200, { items: [fixture.workflow], next_page_token: null });
    }
    if (value.includes('/workflow/workflow-p1/job')) {
      return response(200, { items: [], next_page_token: null });
    }
    if (value.includes('/insights/')) throw new Error(`insights transport failed: ${signedUrl}`);
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  assert.equal(report.insights.available, false);
  assert.equal(report.insights.coverage, 'unavailable');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, []);
  assert.deepEqual(report.insights.jobErrorsByWorkflow, {});
  assert.doesNotMatch(report.insights.error, /deadbeef|AKIAEXAMPLE|sectok/);
  assert.match(report.insights.error, /\[REDACTED\]/);

  const result = await main(['--limit', '1', '--json'], {
    cwd: process.cwd(),
    env: { CIRCLE_TOKEN: 'token', CIRCLE_PROJECT_SLUG: 'circleci/org/repo' },
    fetchImpl,
  });
  assert.equal(result.exitCode, 0);
  assert.doesNotMatch(result.output, /deadbeef|AKIAEXAMPLE|sectok/);
});

test('cli prints help to stdout and errors to stderr once', (t) => {
  const scriptPath = fileURLToPath(new URL('./collect-timings.mjs', import.meta.url));
  const help = spawnSync(process.execPath, [scriptPath, '--help'], { encoding: 'utf8' });
  assert.equal(help.status, 0);
  assert.match(help.stdout, /collect-timings\.mjs/);
  assert.equal(help.stderr, '');
  const dir = mkdtempSync(join(tmpdir(), 'collect-timings-cli-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const env = { ...process.env };
  delete env.CIRCLE_TOKEN;
  const failure = spawnSync(process.execPath, [scriptPath, '--limit', '1'], {
    encoding: 'utf8',
    env,
    cwd: dir,
  });
  assert.notEqual(failure.status, 0);
  assert.equal(failure.stdout, '');
  assert.match(failure.stderr, /CIRCLE_TOKEN/);
});

test('insights valid records and empty arrays produce complete coverage', async () => {
  const valid = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: [
          {
            name: 'web-validation',
            metrics: {
              total_runs: 2,
              failed_runs: 1,
              total_credits_used: 10,
              median_credits_used: 5,
              duration_metrics: { min: 100, mean: 200, median: 200, p95: 300, max: 400 },
            },
          },
        ],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 3, failed_runs: 1, total_credits_used: 9 } }],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          {
            name: 'pilot-validation',
            metrics: { total_runs: 4, failed_runs: 1, total_credits_used: 100, median_credits_used: 25 },
          },
          {
            name: 'protected-branch-validation',
            metrics: { total_runs: 2, total_credits_used: 20, median_credits_used: 10 },
          },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(valid.insights.available, true);
  assert.equal(valid.insights.coverage, 'complete');
  assert.equal(valid.insights.jobsComplete, true);
  assert.deepEqual(valid.insights.incompleteWorkflows, []);
  assert.deepEqual(valid.insights.jobErrorsByWorkflow, {});
  assert.equal(valid.insights.workflows['pilot-validation'].totalRuns, 4);
  assert.equal(valid.insights.workflows['pilot-validation'].medianCredits, 25);
  assert.equal(valid.insights.workflows['pilot-validation'].avgCreditsPerRun, 25);
  assert.equal(valid.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalCredits, 10);
  assert.equal(valid.insights.jobsByWorkflow['protected-branch-validation']['web-validation'].totalCredits, 9);
  assert.equal(valid.insights.jobsByWorkflow['pilot-validation']['web-validation'].durationSeconds.median, 200);
  assert.equal(valid.insights.jobs['web-validation'].totalRuns, 5);
  assert.equal(valid.insights.jobs['web-validation'].totalCredits, 19);
  assert.equal(valid.jobMetrics['web-validation'].insightsTotalCredits, 19);
  assert.equal(valid.jobMetrics['web-validation'].insightsAvgCreditsPerRun, 3.8);
  assert.match(formatMarkdown(valid), /- Coverage: complete/);

  const empty = await collectWithInsights(() => response(200, { items: [] }));
  assert.equal(empty.insights.available, true);
  assert.equal(empty.insights.coverage, 'complete');
  assert.equal(empty.insights.jobsComplete, true);
  assert.deepEqual(empty.insights.workflows, {});
  assert.deepEqual(empty.insights.jobs, {});
  assert.deepEqual(empty.insights.incompleteWorkflows, []);
  assert.deepEqual(empty.insights.jobErrorsByWorkflow, {});
  assert.equal(empty.jobMetrics['web-validation'].insightsTotalCredits, null);
});

test('nameless insight records fail closed without losing healthy workflow data', async () => {
  const report = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [{}] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.match(report.insights.jobErrorsByWorkflow['protected-branch-validation'], /missing non-empty name/);
  assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalCredits, 10);
  assert.equal(report.insights.jobsByWorkflow['protected-branch-validation'], undefined);
  assert.deepEqual(report.insights.jobs, {});
  assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
  assert.match(formatMarkdown(report), /- Coverage: partial/);
  assert.match(formatMarkdown(report), /Combined cross-workflow job credit totals: withheld/);

  const unavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) return response(200, { items: [{}] });
    return response(200, { items: [] });
  });
  assert.equal(unavailable.insights.available, false);
  assert.equal(unavailable.insights.coverage, 'unavailable');
  assert.equal(unavailable.insights.jobsComplete, false);
  assert.match(unavailable.insights.error, /missing non-empty name/);
  assert.deepEqual(unavailable.insights.jobs, {});
  assert.deepEqual(unavailable.insights.workflows, {});
  assert.match(formatMarkdown(unavailable), /- Coverage: unavailable/);
});

test('invalid insight records, metrics, containers, and nested jobs fail closed', async () => {
  assert.throws(() => parseInsights({ items: [{}] }), /missing non-empty name/);
  assert.throws(() => parseInsights({ items: [{ name: '' }] }), /missing non-empty name/);
  assert.throws(() => parseInsights({ items: [{ name: '   ' }] }), /missing non-empty name/);
  assert.throws(() => parseInsights({ items: [{ name: 42 }] }), /missing non-empty name/);
  assert.throws(() => parseInsights({ items: [null] }), /expected a plain object/);
  assert.throws(() => parseInsights({ items: [{ name: 'wf', metrics: 'bad' }] }), /expected a plain object/);
  assert.throws(() => parseInsights({ items: [{ name: 'wf', metrics: [] }] }), /expected a plain object/);
  assert.throws(() => parseInsights({ items: [{ name: 'wf', metrics: 123 }] }), /expected a plain object/);
  assert.throws(
    () => parseInsights({ items: [{ name: 'wf', metrics: { duration_metrics: [] } }] }),
    /duration metrics/,
  );
  for (const value of ['NaN', 'abc', {}, [], true, '', -1]) {
    assert.throws(
      () => parseInsights({ items: [{ name: 'wf', metrics: { total_credits_used: value } }] }),
      /Invalid CircleCI Insights metric/,
    );
  }
  assert.throws(() => parseInsights({ items: [{ name: 'wf', jobs: 'bad' }] }), /Unsupported CircleCI Insights entry format/);
  assert.throws(() => parseInsights({ items: [{ name: 'wf', job_metrics: {} }] }), /Unsupported CircleCI Insights entry format/);
  assert.throws(() => parseInsights({ items: [{ name: 'wf', jobs: [{}] }] }), /Unsupported CircleCI Insights entry format/);
  assert.throws(
    () => parseInsights({ items: [{ name: 'wf', jobs: [{ name: 'job', metrics: { total_runs: 'bad' } }] }] }),
    /Unsupported CircleCI Insights entry format/,
  );
  assert.throws(() => parseInsights({ items: 'bad' }), /missing items array/);
  assert.throws(() => parseInsights({ workflows: [{ name: 'w', total_runs: 1 }] }), /missing items array/);
  assert.throws(() => parseInsights({ data: [{ name: 'd', metrics: { total_runs: 2 } }] }), /missing items array/);

  const report = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_credits_used: 'bad' } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_runs: 1, total_credits_used: 5 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  assert.equal(report.insights.jobsComplete, false);
  assert.deepEqual(report.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(report.insights.jobErrorsByWorkflow['pilot-validation'], /Invalid CircleCI Insights metric/);
  assert.equal(report.insights.jobsByWorkflow['protected-branch-validation']['web-validation'].totalCredits, 5);
  assert.deepEqual(report.insights.jobs, {});
  assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
  assert.equal(report.jobMetrics['web-validation'].insightsAvgCreditsPerRun, null);

  const nestedReport = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 1 }, jobs: [{}] }],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(nestedReport.insights.available, true);
  assert.equal(nestedReport.insights.coverage, 'partial');
  assert.deepEqual(nestedReport.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(nestedReport.insights.jobErrorsByWorkflow['pilot-validation'], /Unsupported CircleCI Insights entry format/);
  assert.deepEqual(nestedReport.insights.jobs, {});
});

test('duplicate insight identities fail closed across pages and records', async () => {
  assert.throws(
    () =>
      parseInsights({
        items: [{ name: 'wf', jobs: [{ name: 'web-validation' }, { name: ' web-validation ' }] }],
      }),
    /Unsupported CircleCI Insights entry format/,
  );
  assert.throws(
    () =>
      parseInsights({
        items: [{ name: 'wf', job_metrics: [{ name: 'web-validation' }, { name: 'web-validation' }] }],
      }),
    /Unsupported CircleCI Insights entry format/,
  );
  assert.throws(
    () =>
      parseInsights({
        items: [
          { name: 'wf-a', jobs: [{ name: 'web-validation' }] },
          { name: 'wf-b', jobs: [{ name: 'web-validation' }] },
        ],
      }),
    /Unsupported CircleCI Insights entry format/,
  );

  const duplicatePage = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: [
          { name: 'web-validation', metrics: { total_runs: 1, total_credits_used: 5 } },
          { name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
        ],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(duplicatePage.insights.available, true);
  assert.equal(duplicatePage.insights.coverage, 'partial');
  assert.deepEqual(duplicatePage.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(
    duplicatePage.insights.jobErrorsByWorkflow['pilot-validation'],
    /Duplicate CircleCI Insights entry: web-validation/,
  );
  assert.deepEqual(duplicatePage.insights.jobs, {});
  assert.equal(duplicatePage.jobMetrics['web-validation'].insightsTotalCredits, null);

  const duplicateAcrossPages = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      const pageToken = new URL(value).searchParams.get('page-token');
      if (!pageToken) {
        return response(200, {
          items: [{ name: 'web-validation', metrics: { total_runs: 1, total_credits_used: 5 } }],
          next_page_token: 'jobs-page-2',
        });
      }
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
        next_page_token: null,
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(duplicateAcrossPages.insights.coverage, 'partial');
  assert.deepEqual(duplicateAcrossPages.insights.incompleteWorkflows, ['pilot-validation']);
  assert.match(
    duplicateAcrossPages.insights.jobErrorsByWorkflow['pilot-validation'],
    /Duplicate CircleCI Insights entry: web-validation/,
  );
  assert.deepEqual(duplicateAcrossPages.insights.jobs, {});

  const duplicateWorkflow = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: ' pilot-validation ', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    return response(200, { items: [] });
  });
  assert.equal(duplicateWorkflow.insights.available, false);
  assert.equal(duplicateWorkflow.insights.coverage, 'unavailable');
  assert.match(duplicateWorkflow.insights.error, /Duplicate CircleCI Insights entry: pilot-validation/);
  assert.deepEqual(duplicateWorkflow.insights.jobs, {});
});

test('missing credit metrics on any workflow withhold merged credit totals', async () => {
  const build = (protectedMetrics) =>
    collectWithInsights((value) => {
      if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
        return response(200, {
          items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }],
        });
      }
      if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
        return response(200, { items: [{ name: 'web-validation', metrics: protectedMetrics }] });
      }
      if (value.includes(`${INSIGHTS_ROOT}?`)) {
        return response(200, {
          items: [
            { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
            { name: 'protected-branch-validation', metrics: { total_runs: 3 } },
          ],
        });
      }
      throw new Error(`unexpected url ${value}`);
    });
  for (const protectedMetrics of [{ total_runs: 3 }, { total_runs: 3, total_credits_used: null }]) {
    const report = await build(protectedMetrics);
    assert.equal(report.insights.available, true);
    assert.equal(report.insights.coverage, 'complete');
    assert.equal(report.insights.jobsComplete, true);
    assert.equal(report.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalCredits, 10);
    assert.equal(report.insights.jobsByWorkflow['protected-branch-validation']['web-validation'].totalCredits, null);
    const merged = report.insights.jobs['web-validation'];
    assert.equal(merged.totalRuns, 5);
    assert.equal(merged.totalCredits, null);
    assert.equal(merged.avgCreditsPerRun, null);
    assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
    assert.equal(report.jobMetrics['web-validation'].insightsAvgCreditsPerRun, null);
    assert.match(formatMarkdown(report), /- Coverage: complete/);
  }
});

test('invalid later insight pages fail closed per endpoint', async () => {
  const buildJobsReport = (secondPage) =>
    collectWithInsights((value) => {
      if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
        const pageToken = new URL(value).searchParams.get('page-token');
        if (!pageToken) {
          return response(200, {
            items: [{ name: 'web-validation', metrics: { total_runs: 1, total_credits_used: 5 } }],
            next_page_token: 'jobs-page-2',
          });
        }
        return response(200, secondPage);
      }
      if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
        return response(200, { items: [] });
      }
      if (value.includes(`${INSIGHTS_ROOT}?`)) {
        return response(200, {
          items: [
            { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
            { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
          ],
        });
      }
      throw new Error(`unexpected url ${value}`);
    });
  for (const secondPage of [{ items: [{}] }, {}, { items: [], next_page_token: 123 }]) {
    const report = await buildJobsReport(secondPage);
    assert.equal(report.insights.available, true);
    assert.equal(report.insights.coverage, 'partial');
    assert.equal(report.insights.jobsComplete, false);
    assert.deepEqual(report.insights.incompleteWorkflows, ['pilot-validation']);
    assert.deepEqual(report.insights.jobs, {});
    assert.equal(report.jobMetrics['web-validation'].insightsTotalCredits, null);
  }

  const workflowsReport = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      const pageToken = new URL(value).searchParams.get('page-token');
      if (!pageToken) {
        return response(200, {
          items: [{ name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } }],
          next_page_token: 'wf-page-2',
        });
      }
      return response(200, { items: [{}] });
    }
    return response(200, { items: [] });
  });
  assert.equal(workflowsReport.insights.available, false);
  assert.equal(workflowsReport.insights.coverage, 'unavailable');
  assert.match(workflowsReport.insights.error, /missing non-empty name/);
  assert.deepEqual(workflowsReport.insights.jobs, {});
});

test('insights http failures preserve healthy workflow data or fail closed', async () => {
  const partial = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(429, { message: 'rate limited' });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(partial.insights.available, true);
  assert.equal(partial.insights.coverage, 'partial');
  assert.equal(partial.insights.jobsComplete, false);
  assert.deepEqual(partial.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.match(partial.insights.jobErrorsByWorkflow['protected-branch-validation'], /HTTP 429/);
  assert.equal(partial.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalCredits, 10);
  assert.deepEqual(partial.insights.jobs, {});
  assert.equal(partial.jobMetrics['web-validation'].insightsTotalCredits, null);
  assert.match(formatMarkdown(partial), /Combined cross-workflow job credit totals: withheld/);

  const unavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) return response(429, { message: 'rate limited' });
    return response(200, { items: [] });
  });
  assert.equal(unavailable.insights.available, false);
  assert.equal(unavailable.insights.coverage, 'unavailable');
  assert.equal(unavailable.insights.jobsComplete, false);
  assert.match(unavailable.insights.error, /HTTP 429/);
  assert.deepEqual(unavailable.insights.jobs, {});
  assert.equal(unavailable.jobMetrics['web-validation'].insightsTotalCredits, null);
});

test('insights validation errors redact credentials in json and markdown', async () => {
  const token = 'super-secret-token-value';
  const signedUrl =
    'https://bucket.s3.amazonaws.com/obj?X-Amz-Algorithm=AWS4-HMAC-SHA256&X-Amz-Credential=AKIAEXAMPLE&X-Amz-Signature=deadbeef&X-Amz-Security-Token=sectok';
  const report = await collectWithInsights(
    (value) => {
      if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
        return response(200, {
          items: [{ name: 'web-validation', metrics: { total_credits_used: `${signedUrl} ${token}` } }],
        });
      }
      if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
        return response(200, { items: [] });
      }
      if (value.includes(`${INSIGHTS_ROOT}?`)) {
        return response(200, {
          items: [
            { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
            { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
          ],
        });
      }
      throw new Error(`unexpected url ${value}`);
    },
    { token },
  );
  assert.equal(report.insights.available, true);
  assert.equal(report.insights.coverage, 'partial');
  const jobError = report.insights.jobErrorsByWorkflow['pilot-validation'];
  assert.match(jobError, /Invalid CircleCI Insights metric/);
  assert.match(jobError, /\[REDACTED\]/);
  const markdown = formatMarkdown(report);
  const json = JSON.stringify(report);
  for (const text of [jobError, markdown, json]) {
    assert.doesNotMatch(text, /super-secret-token-value|deadbeef|AKIAEXAMPLE|sectok/);
  }
  assert.match(markdown, /\[REDACTED\]/);
  assert.match(json, /\[REDACTED\]/);

  const httpReport = await collectWithInsights(
    (value) => {
      if (value.includes(`${INSIGHTS_ROOT}?`)) {
        throw new Error(`CircleCI API returned HTTP 503 for ${signedUrl} ${token}`);
      }
      return response(200, { items: [] });
    },
    { token },
  );
  assert.equal(httpReport.insights.available, false);
  assert.equal(httpReport.insights.coverage, 'unavailable');
  assert.match(httpReport.insights.error, /\[REDACTED\]/);
  for (const text of [httpReport.insights.error, formatMarkdown(httpReport), JSON.stringify(httpReport)]) {
    assert.doesNotMatch(text, /super-secret-token-value|deadbeef|AKIAEXAMPLE|sectok/);
  }
});

test('null or missing metric containers fail closed', async () => {
  assert.throws(() => parseInsights({ items: [{ name: 'web-validation', metrics: null }] }), /expected a plain object/);
  assert.throws(() => parseInsights({ items: [{ name: 'web-validation' }] }), /expected a plain object/);
  assert.throws(
    () => parseInsights({ items: [{ name: 'web-validation', metrics: { duration_metrics: null } }] }),
    /duration metrics/,
  );

  const nullReport = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: null }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(nullReport.insights.available, true);
  assert.equal(nullReport.insights.coverage, 'partial');
  assert.equal(nullReport.insights.jobsComplete, false);
  assert.deepEqual(nullReport.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.equal(nullReport.insights.jobsByWorkflow['pilot-validation']['web-validation'].totalCredits, 10);
  assert.equal(nullReport.insights.jobsByWorkflow['protected-branch-validation'], undefined);
  assert.deepEqual(nullReport.insights.jobs, {});
  const nullJob = nullReport.jobMetrics['web-validation'];
  assert.equal(nullJob.insightsTotalCredits, null);
  assert.equal(nullJob.insightsAvgCreditsPerRun, null);
  assert.equal(nullJob.insightsMedianCredits, null);

  const missingReport = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation' }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(missingReport.insights.coverage, 'partial');
  assert.deepEqual(missingReport.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.deepEqual(missingReport.insights.jobs, {});

  const durationReport = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, {
        items: [{ name: 'web-validation', metrics: { total_runs: 3, total_credits_used: 9, duration_metrics: null } }],
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(durationReport.insights.coverage, 'partial');
  assert.deepEqual(durationReport.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.deepEqual(durationReport.insights.jobs, {});

  const workflowUnavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, { items: [{ name: 'pilot-validation', metrics: null }] });
    }
    return response(200, { items: [] });
  });
  assert.equal(workflowUnavailable.insights.available, false);
  assert.equal(workflowUnavailable.insights.coverage, 'unavailable');
  assert.deepEqual(workflowUnavailable.insights.jobs, {});
});

test('id-only insight records fail closed', async () => {
  assert.throws(
    () => parseInsights({ items: [{ id: 'web-validation', metrics: { total_credits_used: 12 } }] }),
    /missing non-empty name/,
  );

  const partial = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, { items: [{ name: 'web-validation', metrics: { total_runs: 2, total_credits_used: 10 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [{ id: 'web-validation', metrics: { total_credits_used: 12 } }] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 10 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(partial.insights.available, true);
  assert.equal(partial.insights.coverage, 'partial');
  assert.equal(partial.insights.jobsComplete, false);
  assert.deepEqual(partial.insights.incompleteWorkflows, ['protected-branch-validation']);
  assert.deepEqual(partial.insights.jobs, {});
  const idJob = partial.jobMetrics['web-validation'];
  assert.equal(idJob.insightsTotalCredits, null);
  assert.equal(idJob.insightsAvgCreditsPerRun, null);
  assert.equal(idJob.insightsMedianCredits, null);

  const unavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, { items: [{ id: 'web-validation', metrics: { total_credits_used: 12 } }] });
    }
    return response(200, { items: [] });
  });
  assert.equal(unavailable.insights.available, false);
  assert.equal(unavailable.insights.coverage, 'unavailable');
  assert.deepEqual(unavailable.insights.jobs, {});
});

test('mixed direct and nested job formats fail closed', async () => {
  const sameName = [
    { name: 'web-validation', metrics: { total_credits_used: 12 } },
    { name: 'other', metrics: { total_runs: 1 }, jobs: [{ name: 'web-validation', metrics: { total_credits_used: 4 } }] },
  ];
  const distinct = [
    { name: 'web-validation', metrics: { total_credits_used: 12 } },
    { name: 'other', metrics: { total_runs: 1 }, jobs: [{ name: 'job-x', metrics: { total_credits_used: 4 } }] },
  ];
  for (const payload of [sameName, distinct]) {
    assert.throws(() => parseInsights({ items: payload }), /Unsupported CircleCI Insights entry format/);
  }
  assert.throws(
    () => parseInsights({ items: [{ name: 'wf', jobs: [{ name: 'job', metrics: { total_runs: 1 } }] }] }),
    /Unsupported CircleCI Insights entry format/,
  );
  assert.throws(
    () => parseInsights({ items: [{ name: 'wf', job_metrics: [{ name: 'job', metrics: { total_runs: 1 } }] }] }),
    /Unsupported CircleCI Insights entry format/,
  );

  const partial = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) {
      return response(200, {
        items: sameName,
      });
    }
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) {
      return response(200, { items: [] });
    }
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(partial.insights.available, true);
  assert.equal(partial.insights.coverage, 'partial');
  assert.equal(partial.insights.jobsComplete, false);
  assert.deepEqual(partial.insights.incompleteWorkflows, ['pilot-validation']);
  assert.deepEqual(partial.insights.jobs, {});
  const mixedJob = partial.jobMetrics['web-validation'];
  assert.equal(mixedJob.insightsTotalCredits, null);
  assert.equal(mixedJob.insightsAvgCreditsPerRun, null);
  assert.equal(mixedJob.insightsMedianCredits, null);

  const unavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, { items: sameName });
    }
    return response(200, { items: [] });
  });
  assert.equal(unavailable.insights.available, false);
  assert.equal(unavailable.insights.coverage, 'unavailable');
  assert.deepEqual(unavailable.insights.jobs, {});
});

test('nested jobs and job_metrics inside insight metrics fail closed', async () => {
  for (const container of ['jobs', 'job_metrics']) {
    assert.throws(
      () => parseInsights({ items: [{ name: 'web-validation', metrics: { total_runs: 2, [container]: [] } }] }),
      /Unsupported CircleCI Insights entry format/,
    );
  }

  const nestedJob = {
    name: 'web-validation',
    metrics: { total_runs: 2, total_credits_used: 6, jobs: [{ name: 'child' }] },
  };
  const partial = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}/pilot-validation/jobs`)) return response(200, { items: [nestedJob] });
    if (value.includes(`${INSIGHTS_ROOT}/protected-branch-validation/jobs`)) return response(200, { items: [] });
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [
          { name: 'pilot-validation', metrics: { total_runs: 2, total_credits_used: 6 } },
          { name: 'protected-branch-validation', metrics: { total_runs: 3, total_credits_used: 9 } },
        ],
      });
    }
    throw new Error(`unexpected url ${value}`);
  });
  assert.equal(partial.insights.available, true);
  assert.equal(partial.insights.coverage, 'partial');
  assert.deepEqual(partial.insights.incompleteWorkflows, ['pilot-validation']);
  assert.deepEqual(partial.insights.jobs, {});
  const nestedJobMetrics = partial.jobMetrics['web-validation'];
  assert.equal(nestedJobMetrics.insightsTotalCredits, null);
  assert.equal(nestedJobMetrics.insightsMedianCredits, null);
  assert.equal(nestedJobMetrics.insightsAvgCreditsPerRun, null);

  const unavailable = await collectWithInsights((value) => {
    if (value.includes(`${INSIGHTS_ROOT}?`)) {
      return response(200, {
        items: [{ name: 'pilot-validation', metrics: { total_runs: 2, job_metrics: [] } }],
      });
    }
    return response(200, { items: [] });
  });
  assert.equal(unavailable.insights.available, false);
  assert.equal(unavailable.insights.coverage, 'unavailable');
  assert.deepEqual(unavailable.insights.jobs, {});
  assert.equal(unavailable.jobMetrics['web-validation'].insightsTotalCredits, null);
});

test('failed and error workflows with zero failed jobs count as unknown failures', async () => {
  for (const status of ['failed', 'error']) {
    const result = classifyFailures([{ id: 'pipeline-1', workflowStatus: status, jobs: [] }]);
    assert.equal(result.failedWorkflowRuns, 1);
    assert.equal(result.uniqueFailedPipelines, 1);
    assert.equal(result.rawFailedJobs, 0);
    assert.deepEqual(result.categories.unknown, { uniquePipelines: 1, rawJobs: 0 });
    assert.deepEqual(result.failedPipelines[0].categories, ['unknown']);
  }

  for (const status of ['failed', 'error']) {
    const fixture = pipeline('p1', 'main', '2026-01-01T00:00:00.000Z', '2026-01-01T00:01:00.000Z');
    const workflow = { ...fixture.workflow, status };
    const fetchImpl = async (url) => {
      const value = String(url);
      if (value.endsWith('/pipeline')) return response(200, { items: [fixture.pipeline], next_page_token: null });
      if (value.includes('/pipeline/p1/workflow')) return response(200, { items: [workflow], next_page_token: null });
      if (value.includes('/workflow/workflow-p1/job')) return response(200, { items: [], next_page_token: null });
      if (value.includes('/insights/')) return response(200, { items: [] });
      throw new Error(`unexpected url ${value}`);
    };
    const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
    assert.equal(report.workflowMetrics['pilot-validation'].failedRuns, 1);
    assert.equal(report.workflowMetrics['pilot-validation'].greenRuns, 0);
    assert.equal(report.failureClassification.failedWorkflowRuns, 1);
    assert.equal(report.failureClassification.uniqueFailedPipelines, 1);
    assert.equal(report.failureClassification.rawFailedJobs, 0);
    assert.deepEqual(report.failureClassification.categories.unknown, { uniquePipelines: 1, rawJobs: 0 });
  }
});

test('shared pipeline workflow failures deduplicate zero-job and job evidence exactly', () => {
  const zeroZero = classifyFailures([
    { id: 'pipeline-1', workflowStatus: 'failed', jobs: [] },
    { id: 'pipeline-1', workflowStatus: 'error', jobs: [] },
  ]);
  assert.equal(zeroZero.uniqueFailedPipelines, 1);
  assert.equal(zeroZero.failedWorkflowRuns, 2);
  assert.equal(zeroZero.rawFailedJobs, 0);
  assert.equal(zeroZero.categories.unknown.uniquePipelines, 1);
  assert.equal(zeroZero.categories.unknown.rawJobs, 0);
  assert.equal(zeroZero.failedPipelines[0].workflowCount, 2);
  assert.equal(zeroZero.failedPipelines[0].failedJobCount, 0);
  assert.deepEqual(zeroZero.failedPipelines[0].categories, ['unknown']);

  const mixed = classifyFailures([
    { id: 'pipeline-1', workflowStatus: 'failed', jobs: [] },
    { id: 'pipeline-1', workflowStatus: 'failed', jobs: [{ name: 'web-validation', status: 'failed' }] },
  ]);
  assert.equal(mixed.uniqueFailedPipelines, 1);
  assert.equal(mixed.failedWorkflowRuns, 2);
  assert.equal(mixed.rawFailedJobs, 1);
  assert.equal(mixed.categories['web-unit'].uniquePipelines, 1);
  assert.equal(mixed.categories['web-unit'].rawJobs, 1);
  assert.equal(mixed.categories.unknown.uniquePipelines, 1);
  assert.equal(mixed.categories.unknown.rawJobs, 0);
  assert.deepEqual([...mixed.failedPipelines[0].categories].sort(), ['unknown', 'web-unit']);
});

test('non-failure workflow statuses with zero failed jobs are not failures', async () => {
  const statuses = ['success', 'canceled', 'cancelled', 'skipped', 'pending', 'running', 'on_hold', 'not_run'];
  const result = classifyFailures(
    statuses.map((status) => ({ id: `pipeline-${status}`, workflowStatus: status, jobs: [] })),
  );
  assert.equal(result.failedWorkflowRuns, 0);
  assert.equal(result.uniqueFailedPipelines, 0);
  assert.equal(result.rawFailedJobs, 0);
  assert.equal(result.categories.unknown.uniquePipelines, 0);

  const pipelineEntry = {
    id: 'p1',
    number: 1,
    created_at: '2026-01-01T00:00:00.000Z',
    vcs: { revision: 'a'.repeat(40), branch: 'main' },
  };
  const workflows = statuses.map((status, index) => ({
    id: `wf-${index}`,
    name: `workflow-${status}`,
    status,
    created_at: '2026-01-01T00:00:00.000Z',
    stopped_at: '2026-01-01T00:01:00.000Z',
    pipeline_id: 'p1',
  }));
  const fetchImpl = async (url) => {
    const value = String(url);
    if (value.endsWith('/pipeline')) return response(200, { items: [pipelineEntry], next_page_token: null });
    if (value.includes('/pipeline/p1/workflow')) return response(200, { items: workflows, next_page_token: null });
    if (/\/workflow\/[^/]+\/job/.test(value)) return response(200, { items: [], next_page_token: null });
    if (value.includes('/insights/')) return response(200, { items: [] });
    throw new Error(`unexpected url ${value}`);
  };
  const report = await collectTimings({ projectSlug: 'circleci/org/repo', token: 'token', limit: 1, fetchImpl });
  for (const status of statuses) {
    assert.equal(report.workflowMetrics[`workflow-${status}`].failedRuns, 0);
  }
  assert.equal(report.failureClassification.failedWorkflowRuns, 0);
  assert.equal(report.failureClassification.uniqueFailedPipelines, 0);
  assert.equal(report.failureClassification.rawFailedJobs, 0);
  assert.equal(report.failureClassification.categories.unknown.uniquePipelines, 0);
});
