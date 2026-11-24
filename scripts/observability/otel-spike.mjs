#!/usr/bin/env node
import { writeFileSync } from 'node:fs';
import { parseArgs } from 'node:util';

import {
  logqlQueries,
  promqlQueries,
  spikeScenarios,
} from './otel-spike-queries.mjs';

const { values } = parseArgs({
  options: {
    target: { type: 'string' },
    scenario: { type: 'string', default: 'warm-sequential' },
    path: { type: 'string' },
    writer: { type: 'string' },
    route: { type: 'string' },
    method: { type: 'string' },
    'status-class': { type: 'string' },
    'writer-label': { type: 'string' },
    count: { type: 'string' },
    concurrency: { type: 'string' },
    'idle-ms': { type: 'string', default: '120000' },
    release: { type: 'string', default: 'unknown-revision' },
    out: { type: 'string' },
    'print-queries': { type: 'boolean', default: false },
    'window': { type: 'string', default: '5m' },
    'timeout-ms': { type: 'string', default: '10000' },
  },
});

if (values['print-queries']) {
  const printWindow = values.window ?? '5m';
  const printWriter = values.writer?.trim() || undefined;
  const printRoute = values.route ? normalizePath(values.route) : undefined;
  const printMethod = (values.method ?? 'GET').trim().toUpperCase();
  const printStatusClass = (values['status-class'] ?? '2xx').trim();
  const printWriterLabel = (values['writer-label'] ?? 'service_instance_id').trim();
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(printWriterLabel)) fail('--writer-label must be a valid Prometheus label name');
  process.stdout.write(
    `${JSON.stringify(
      {
        promql: promqlQueries({
          window: printWindow,
          instance: printWriter,
          route: printRoute ?? '/health',
          method: printMethod,
          statusClass: printStatusClass,
          writerLabel: printWriterLabel,
        }),
        logql: logqlQueries({ window: printWindow, route: printRoute }),
      },
      null,
      2,
    )}\n`,
  );
  process.exit(0);
}

if (!values.target) {
  fail('--target is required (approved hosted DEV or local API origin)');
}
if (!spikeScenarios.includes(values.scenario)) {
  fail(`--scenario must be one of: ${spikeScenarios.join(', ')}`);
}

const target = normalizeTarget(values.target);
const scenario = values.scenario;
const plan = scenarioPlan(scenario);
const path = normalizePath(values.path ?? plan.path);
const writer = values.writer?.trim() || undefined;
const queryRoute = normalizePath(values.route ?? path);
const queryMethod = (values.method ?? 'GET').trim().toUpperCase();
const queryStatusClass = (values['status-class'] ?? '2xx').trim();
const writerLabel = (values['writer-label'] ?? 'service_instance_id').trim();
if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(writerLabel)) fail('--writer-label must be a valid Prometheus label name');
const count = positiveInt(values.count ?? plan.count, '--count');
const concurrency = positiveInt(
  values.concurrency ?? plan.concurrency,
  '--concurrency',
);
const idleMs = nonNegativeInt(values['idle-ms'], '--idle-ms');
const timeoutMs = positiveInt(values['timeout-ms'], '--timeout-ms');

if (scenario === 'cold-single-request') {
  if (count !== 1) fail('--count must be 1 for cold-single-request');
  if (concurrency !== 1) fail('--concurrency must be 1 for cold-single-request');
}

const startedAt = new Date();
const headers = { 'user-agent': 'gymtrack-obs-101-spike/1.0' };
const bypass = process.env.SPIKE_VERCEL_BYPASS_SECRET?.trim();
if (bypass) headers['x-vercel-protection-bypass'] = bypass;

const requests = [];
let expectedRequests = 0;
let firstBatch = [];

async function main() {
  if (scenario === 'idle-resume') {
    expectedRequests += 1;
    firstBatch = await runBatch(1, 1);
    await sleep(idleMs);
    expectedRequests += 1;
    firstBatch = firstBatch.concat(await runBatch(1, 1));
  } else if (scenario === 'concurrent' || scenario === 'multiple-instances') {
    expectedRequests += count;
    firstBatch = await runBatch(count, concurrency);
  } else {
    expectedRequests += count;
    firstBatch = await runBatch(count, 1);
  }

  const completedAt = new Date();
  const statusCounts = {};
  let networkErrors = 0;
  let incompleteRequests = 0;
  for (const request of firstBatch) {
    if (request.status === null || request.bodyRead !== 'ok') {
      networkErrors += 1;
      if (request.status !== null) incompleteRequests += 1;
      continue;
    }
    statusCounts[request.status] = (statusCounts[request.status] ?? 0) + 1;
  }

  const unexpectedStatus = firstBatch.filter(
    (request) =>
      request.status !== null &&
      request.bodyRead === 'ok' &&
      !plan.expectedStatuses.includes(request.status),
  );

  const completedRequests = firstBatch.filter((request) => request.completed).length;

  const evidence = {
    issue: 36,
    specification: 'OBS-001 v1.2 OBS-101',
    scenario,
    target,
    path,
    release: values.release,
    writerIdentity: writer ?? null,
    queryRoute,
    utcWindow: {
      start: startedAt.toISOString(),
      end: completedAt.toISOString(),
    },
    expectation: {
      expectedRequests,
      completedRequests,
      expectedStatuses: plan.expectedStatuses,
      note: plan.note,
    },
    accounted: {
      expectedRequests,
      completedRequests,
      networkErrors,
      incompleteRequests,
      unexpectedStatusCount: unexpectedStatus.length,
      statusCounts,
    },
    countsMatch:
      expectedRequests === completedRequests &&
      networkErrors === 0 &&
      incompleteRequests === 0 &&
      unexpectedStatus.length === 0,
    requests,
    queries: {
      promql: promqlQueries({
        window: values.window,
        instance: writer,
        route: queryRoute,
        method: queryMethod,
        statusClass: queryStatusClass,
        writerLabel,
      }),
      logql: logqlQueries({ window: values.window, route: queryRoute }),
    },
  };

  if (values.out) writeFileSync(values.out, `${JSON.stringify(evidence, null, 2)}\n`);
  process.stdout.write(
    `${JSON.stringify(
      {
        scenario,
        target,
        utcWindow: evidence.utcWindow,
        countsMatch: evidence.countsMatch,
        accounted: evidence.accounted,
        out: values.out ?? null,
        next: 'Compare these independent counts with the PromQL and LogQL queries for the same UTC window.',
      },
      null,
      2,
    )}\n`,
  );

  if (!evidence.countsMatch) process.exitCode = 1;
}

async function runBatch(total, parallelism) {
  const results = [];
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < total) {
      const index = nextIndex++;
      results.push(await send(index));
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(parallelism, total) }, () => worker()),
  );
  return results.sort((left, right) => left.index - right.index);
}

async function send(index) {
  const requestStartedAt = new Date();
  let status = null;
  let error = null;
  let bodyRead = 'ok';
  const began = process.hrtime.bigint();
  try {
    const response = await fetch(`${target}${path}`, {
      method: 'GET',
      headers,
      redirect: 'manual',
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = response.status;
    try {
      await response.arrayBuffer();
    } catch (caught) {
      bodyRead = 'failed';
      error = caught instanceof Error ? caught.name : 'UnknownError';
    }
  } catch (caught) {
    error = caught instanceof Error ? caught.name : 'UnknownError';
    status = status ?? null;
  }
  const durationMs = Number(process.hrtime.bigint() - began) / 1_000_000;
  const completed =
    status !== null &&
    plan.expectedStatuses.includes(status) &&
    bodyRead === 'ok';
  const record = {
    index,
    utcStart: requestStartedAt.toISOString(),
    durationMs: Math.round(durationMs * 1000) / 1000,
    status,
    bodyRead,
    error,
    completed,
  };
  requests.push(record);
  return record;
}

function scenarioPlan(name) {
  switch (name) {
    case 'cold-single-request':
      return {
        count: 1,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'Run only after the owner independently verifies a cold instance, a single writer identity, and an empty observation window. Exactly one request is sent.',
      };
    case 'warm-sequential':
      return {
        count: 10,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'Run after at least one warm-up request that is excluded from the evidence window.',
      };
    case 'concurrent':
    case 'multiple-instances':
      return {
        count: 20,
        concurrency: 5,
        path: '/health',
        expectedStatuses: [200],
        note:
          name === 'multiple-instances'
            ? 'Owner must confirm more than one live instance before this batch.'
            : 'Concurrent requests within the current instance count.',
      };
    case 'idle-resume':
      return {
        count: 1,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'One request, an idle period longer than the platform idle timeout, then one resume request.',
      };
    case 'redeployment':
      return {
        count: 1,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'Owner redeploys the exact release, then runs this script and records both revisions.',
      };
    case 'controlled-5xx':
      return {
        count: 1,
        concurrency: 1,
        path: '/telemetry-spike/failure',
        expectedStatuses: [500],
        note: 'The spike-only route exists only while GYMTRACK_TELEMETRY_MODE=grafana.',
      };
    case 'export-timeout':
    case 'invalid-credentials':
    case 'export-rejection':
      return {
        count: 3,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'Owner applies the export fault (timeout, invalid credentials or rejected payload) before running this batch; API responses must remain successful.',
      };
    case 'missing-telemetry':
      return {
        count: 3,
        concurrency: 1,
        path: '/health',
        expectedStatuses: [200],
        note: 'Owner disables telemetry or withholds ingestion; the batch still succeeds and queries must report absence, not zero traffic.',
      };
    default:
      fail(`unsupported scenario ${name}`);
  }
}

function normalizeTarget(value) {
  let parsed;
  try {
    parsed = new URL(value);
  } catch {
    fail('--target must be a valid origin URL');
  }
  if (parsed.username || parsed.password)
    fail('--target must not contain credentials');
  if (parsed.search || parsed.hash)
    fail('--target must be an origin without query or fragment');
  const loopback = ['127.0.0.1', 'localhost'].includes(parsed.hostname);
  if (parsed.protocol !== 'https:' && !(loopback && parsed.protocol === 'http:')) {
    fail('--target must use https, except for local loopback');
  }
  return parsed.origin;
}

function normalizePath(value) {
  if (!value.startsWith('/') || value.startsWith('//') || value.includes('?')) {
    fail('--path must be a single absolute path without a query string');
  }
  return value;
}

function positiveInt(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1) fail(`${name} must be a positive integer`);
  return parsed;
}

function nonNegativeInt(value, name) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 0) fail(`${name} must be a non-negative integer`);
  return parsed;
}

function sleep(milliseconds) {
  return new Promise((resolve) => setTimeout(resolve, milliseconds));
}

function fail(message) {
  process.stderr.write(`${message}\n`);
  process.exit(2);
}

await main();
