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

test('insights parsing accepts direct workflow arrays', () => {
  const parsed = parseInsights([{ name: 'w', total_runs: 3, failed_runs: 1 }]);
  assert.equal(parsed.workflows.w.totalRuns, 3);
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
  assert.equal(report.jobMetrics['web-validation'].insightsAvgCreditsPerRun, 4);
  assert.match(formatMarkdown(report), /Insights credits \(distinct from billing\)/);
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
