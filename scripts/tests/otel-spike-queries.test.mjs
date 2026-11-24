import assert from 'node:assert/strict';
import { test } from 'node:test';

import {
  logqlQueries,
  promqlQueries,
  spikeScenarios,
} from '../observability/otel-spike-queries.mjs';

test('covers every required hosted spike scenario', () => {
  assert.deepEqual(spikeScenarios, [
    'cold-single-request',
    'warm-sequential',
    'concurrent',
    'multiple-instances',
    'idle-resume',
    'redeployment',
    'export-timeout',
    'invalid-credentials',
    'export-rejection',
    'controlled-5xx',
    'missing-telemetry',
  ]);
});

test('withholds writer-specific cold queries until an identity is verified', () => {
  const queries = promqlQueries({ window: '17m' });
  const ids = queries.map((query) => query.id);
  assert.ok(ids.includes('writer-identity-required'));
  assert.ok(!ids.includes('cold-writer-raw-samples'));
  assert.ok(!ids.some((id) => id.startsWith('cold-writer-')));
});

test('scopes cold-start queries to a verified writer and request dimensions', () => {
  const queries = promqlQueries({
    window: '17m',
    instance: 'writer-123',
    route: '/health',
    method: 'GET',
    statusClass: '2xx',
  });
  const ids = queries.map((query) => query.id);
  assert.ok(ids.includes('cold-writer-identity'));
  assert.ok(ids.includes('cold-writer-raw-samples'));
  assert.ok(ids.includes('cold-writer-last-value'));
  assert.ok(ids.includes('cold-writer-increase'));
  assert.ok(ids.includes('cold-writer-presence'));
  assert.ok(ids.includes('cold-writer-absence'));
  const raw = queries.find((query) => query.id === 'cold-writer-raw-samples')?.query;
  assert.match(raw, /service_instance_id="writer-123"/);
  assert.match(raw, /http_route="\/health"/);
  assert.match(raw, /http_request_method="GET"/);
  assert.match(raw, /http_response_status_class="2xx"/);
  assert.match(raw, /\[17m\]$/);
  const increase = queries.find((query) => query.id === 'cold-writer-increase')?.query;
  assert.doesNotMatch(increase, />=\s*1/);
});

test('keeps the Loki fallback usable for an isolated route', () => {
  const queries = logqlQueries({ window: '17m', route: '/health' });
  const ids = queries.map((query) => query.id);
  assert.ok(ids.includes('isolated-event-count'));
  assert.ok(ids.includes('isolated-event-presence'));
  assert.ok(ids.includes('isolated-event-absence'));
  const count = queries.find((query) => query.id === 'isolated-event-count')?.query;
  assert.match(count, /route="\/health"/);
  assert.match(count, /http\.request\.completed/);
});

test('query strings contain no credentials', () => {
  const promql = promqlQueries({ window: '17m', instance: 'writer-123' }).map((query) => query.query);
  const logql = logqlQueries({ window: '17m', route: '/health' }).map((query) => query.query);
  for (const query of [...promql, ...logql]) {
    assert.doesNotMatch(query, /authorization|token|secret/i);
  }
});
