import { authenticationFailures } from './telemetry.request.js';
import { createHmac } from 'node:crypto';
import type { RequestHandler } from 'express';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';

import { DatabaseService, ReadAdmission } from '../database/database.service.js';
import { readTelemetrySettings } from './telemetry.config.js';
import { countDatabaseStatement, recordRequestMetric, runTimedDatabaseTransaction } from './telemetry.database.js';
import { setActiveTelemetryRuntime } from './telemetry.runtime.js';
import { createAppTelemetry } from './telemetry.bootstrap.js';
import {
  createTelemetry,
  durationHistogramBoundaries,
  flushTelemetryProviders,
  type Telemetry,
} from './telemetry.js';

type Settings = Parameters<typeof createTelemetry>[0];

function settings(
  traceSampleRatio = 1,
  healthTraceSampleRatio = traceSampleRatio,
  authProbeSecret?: string,
): Settings {
  const resolved = readTelemetrySettings({
    GYMTRACK_TELEMETRY_MODE: 'grafana',
    GRAFANA_LOCAL_OTLP_ENDPOINT:
      'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
    GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic-local',
    GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO: String(traceSampleRatio),
    GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO: String(healthTraceSampleRatio),
    ...(authProbeSecret ? { GYMTRACK_AUTH_PROBE_SECRET: authProbeSecret } : {}),
  });
  if (!resolved.enabled) throw new Error('expected enabled telemetry settings');
  return resolved;
}

type Harness = {
  telemetry: Telemetry;
  spans: InMemorySpanExporter;
  metrics: InMemoryMetricExporter;
  logs: InMemoryLogRecordExporter;
  scheduled: Promise<unknown>[];
};

const harnesses: Harness[] = [];

function harness(
  traceSampleRatio = 1,
  backgroundFlushIntervalMillis = 0,
  traceSigningKey?: string,
  uptimeMillis?: () => number,
  healthTraceSampleRatio = traceSampleRatio,
  authProbeSecret?: string,
): Harness {
  const spans = new InMemorySpanExporter();
  const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
  const logs = new InMemoryLogRecordExporter();
  const scheduled: Promise<unknown>[] = [];
  const telemetry = createTelemetry({
    ...settings(traceSampleRatio, healthTraceSampleRatio, authProbeSecret),
    ...(traceSigningKey ? { traceSigningKey } : {}),
  }, {
    exporters: { trace: spans, metric: metrics, log: logs },
    waitUntil: (promise) => scheduled.push(promise),
    backgroundFlushIntervalMillis,
    ...(uptimeMillis ? { uptimeMillis } : {}),
  });
  const created = { telemetry, spans, metrics, logs, scheduled };
  harnesses.push(created);
  return created;
}

afterEach(async () => {
  await Promise.allSettled(harnesses.splice(0).map((item) => item.telemetry.shutdown()));
});

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((complete) => {
    resolve = complete;
  });
  return { promise, resolve };
}

type FakeResponse = {
  statusCode: number;
  writableEnded: boolean;
  writableFinished: boolean;
  once(event: 'finish' | 'close', listener: () => void): FakeResponse;
  finish(): void;
  close(): void;
};

function fakeResponse(statusCode = 200): FakeResponse {
  const listeners = new Map<string, Array<() => void>>();
  const response: FakeResponse = {
    statusCode,
    writableEnded: false,
    writableFinished: false,
    once(event, listener) {
      const existing = listeners.get(event) ?? [];
      existing.push(listener);
      listeners.set(event, existing);
      return response;
    },
    finish() {
      response.writableEnded = true;
      response.writableFinished = true;
      for (const listener of listeners.get('finish') ?? []) listener();
    },
    close() {
      for (const listener of listeners.get('close') ?? []) listener();
    },
  };
  return response;
}

type FakeRequest = {
  method: string;
  baseUrl: string;
  path: string;
  route?: { path: unknown };
  headers: Record<string, string>;
  query: Record<string, string>;
  body: Record<string, unknown>;
};

function fakeRequest(overrides: Partial<FakeRequest> = {}): FakeRequest {
  return {
    method: 'GET',
    baseUrl: '',
    path: '/',
    headers: {},
    query: {},
    body: {},
    ...overrides,
  };
}

function invoke(
  telemetry: Telemetry,
  request: FakeRequest,
  response: FakeResponse,
): void {
  const middleware = telemetry.middleware as RequestHandler;
  middleware(request as never, response as never, () => {});
}

function exportedPayload(item: Harness): string {
  const spanData = item.spans.getFinishedSpans().map((span) => ({
    name: span.name,
    traceId: span.spanContext().traceId,
    parentSpanId: span.parentSpanContext?.spanId,
    attributes: span.attributes,
    status: span.status,
    resource: span.resource.attributes,
  }));
  const logData = item.logs.getFinishedLogRecords().map((record) => ({
    body: record.body,
    severityText: record.severityText,
    attributes: record.attributes,
    resource: record.resource.attributes,
  }));
  const metricData = item.metrics.getMetrics().flatMap((resource) =>
    resource.scopeMetrics.flatMap((scope) =>
      scope.metrics.map((metric) => ({
        name: metric.descriptor.name,
        dataPoints: metric.dataPoints.map((point) => ({
          attributes: point.attributes,
          value: 'value' in point ? point.value : undefined,
          count: 'count' in point ? point.count : undefined,
        })),
      })),
    ),
  );
  return JSON.stringify({ spanData, logData, metricData });
}

describe('telemetry disabled mode', () => {
  it('constructs no middleware or exporters and flushes as a no-op', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const telemetry = await createAppTelemetry({
      OTEL_EXPORTER_OTLP_ENDPOINT: 'https://attacker.example.test',
      OTEL_TRACES_SAMPLER: 'always_on',
    });
    expect(telemetry).toBeUndefined();
    expect(warn).not.toHaveBeenCalled();
    warn.mockRestore();
  });

  it('reports a bounded diagnostic for an explicitly requested but unusable mode', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const telemetry = await createAppTelemetry({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic-secret',
    });
    expect(telemetry).toBeUndefined();
    expect(warn).toHaveBeenCalledExactlyOnceWith(
      '[telemetry] disabled: missing-credentials',
    );
    expect(warn.mock.calls.flat().join(' ')).not.toContain('synthetic-secret');
    warn.mockRestore();
  });
});

describe('telemetry request observations', () => {
  it('exports a sanitized warning for a failed mail delivery', async () => {
    const item = harness();
    item.telemetry.reportMailFailure?.('rejected');
    await item.telemetry.flush();
    const records = item.logs.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ severityText: 'WARN', severityNumber: 13 });
    expect(JSON.parse(String(records[0]?.body))).toEqual({
      event: 'mail.delivery.failed', release: 'local-dev', outcome: 'rejected',
    });
  });

  it.each([
    { status: 401, category: 'expired_token', durationMs: 20, severity: 'WARN' },
    { status: 401, category: 'missing_bearer', durationMs: 20, severity: 'WARN' },
    { status: 503, category: 'jwks_unavailable', durationMs: 20, severity: 'WARN' },
    { status: 503, category: 'verification_unavailable', durationMs: 20, severity: 'WARN' },
    { status: 503, category: 'read_deadline_exceeded', durationMs: 20, severity: 'WARN' },
    { status: 401, category: 'invalid_token', durationMs: 20, severity: 'WARN' },
    { status: 401, category: 'credential_gate_denied', durationMs: 20, severity: 'WARN' },
    { status: 503, category: 'read_cancelled', durationMs: 20, severity: 'INFO' },
    { status: 403, category: 'permission_denied', durationMs: 20, severity: 'INFO' },
    { status: 403, category: 'credential_gate_denied', durationMs: 20, severity: 'INFO' },
    { status: 403, category: 'permission_denied', durationMs: 1200, severity: 'WARN' },
    { status: 404, category: undefined, durationMs: 20, severity: 'INFO' },
    { status: 400, category: undefined, durationMs: 20, severity: 'INFO' },
    { status: 200, category: undefined, durationMs: 20, severity: 'INFO' },
    { status: 200, category: undefined, durationMs: 999, severity: 'INFO' },
    { status: 200, category: undefined, durationMs: 1000, severity: 'WARN' },
    { status: 200, category: undefined, durationMs: 1200, severity: 'WARN' },
    { status: 408, category: undefined, durationMs: 20, severity: 'WARN' },
    { status: 504, category: undefined, durationMs: 20, severity: 'WARN' },
    { status: 500, category: undefined, durationMs: 20, severity: 'INFO' },
  ] as const)('uses $severity for status $status, $category and $durationMs ms', async ({ status, category, durationMs, severity }) => {
    const item = harness();
    const response = fakeResponse(status);
    const request = fakeRequest({ route: { path: '/members/:id' } });
    const clock = vi.spyOn(process.hrtime, 'bigint').mockReturnValue(0n);
    invoke(item.telemetry, request, response);
    if (category) authenticationFailures.set(request, category);
    clock.mockReturnValue(BigInt(durationMs) * 1_000_000n);
    response.finish();
    clock.mockRestore();
    await item.telemetry.flush();
    const completions = item.logs.getFinishedLogRecords().filter(({ body }) =>
      JSON.parse(String(body)).event === 'http.server.request.completed');
    expect(completions).toHaveLength(1);
    expect(completions[0]).toMatchObject({ severityText: severity });
  });

  it.each([
    { durationMs: 20, severity: 'INFO' },
    { durationMs: 1000, severity: 'WARN' },
  ])('uses $severity when the user leaves after $durationMs ms', async ({ durationMs, severity }) => {
    const item = harness();
    const response = fakeResponse();
    const clock = vi.spyOn(process.hrtime, 'bigint').mockReturnValue(0n);
    invoke(item.telemetry, fakeRequest({ route: { path: '/members' } }), response);
    clock.mockReturnValue(BigInt(durationMs) * 1_000_000n);
    response.close();
    clock.mockRestore();
    await item.telemetry.flush();
    const records = item.logs.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ severityText: severity });
    expect(JSON.parse(String(records[0]?.body))).toMatchObject({ outcome: 'aborted' });
  });

  it.each([
    'missing_bearer', 'malformed_bearer', 'invalid_token', 'expired_token',
    'jwks_unavailable', 'verification_unavailable', 'credential_gate_unavailable',
    'credential_gate_denied', 'permission_denied', 'organization_denied', 'site_denied', 'platform_admin_denied',
  ] as const)('exports one sanitized %s observation', async (category) => {
    const item = harness();
    const status = category === 'credential_gate_unavailable' ? 503 : category.endsWith('_denied') ? 403 : 401;
    const response = fakeResponse(status);
    const request = fakeRequest({
      route: { path: '/members/:id' }, path: '/members/private-id?key=private-query',
      headers: { authorization: 'Bearer private-token' },
      body: { email: 'private@example.com', error: 'private-provider-error', organizationId: 'private-org', siteId: 'private-site' },
    });
    invoke(item.telemetry, request, response);
    authenticationFailures.set(request, category);
    response.finish();
    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords().map((record) => JSON.parse(String(record.body)));
    const metrics = item.metrics.getMetrics().flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics);
    const points = metrics.find((metric) => metric.descriptor.name === 'gymtrack.auth.failure.count')?.dataPoints;
    expect(points).toHaveLength(1);
    expect(points?.[0]).toMatchObject({ value: 1, attributes: { auth_failure: category, status } });
    expect(logs.filter((entry) => entry.auth_failure)).toEqual([
      expect.objectContaining({ event: 'http.server.request.completed', auth_failure: category, status, route: '/members/:id' }),
    ]);
    expect(JSON.stringify([logs, metrics, item.spans.getFinishedSpans().map((span) => span.attributes)])).not.toContain('private');
  });

  it('marks only a secret-bearing unauthenticated GET context 401 response as the auth-api probe', async () => {
    const secret = 'p'.repeat(32);
    const item = harness(1, 0, undefined, undefined, 1, secret);
    const cases = [
      { route: '/v1/me/context', method: 'GET', status: 401, category: 'missing_bearer' as const, headers: { 'x-gymtrack-auth-probe': secret }, probe: 'auth-api' },
      { route: '/v1/me/context', method: 'GET', status: 401, category: 'missing_bearer' as const, headers: {} as Record<string, string>, probe: undefined },
      { route: '/v1/me/context', method: 'GET', status: 401, category: 'missing_bearer' as const, headers: { 'x-gymtrack-auth-probe': 'w'.repeat(32) }, probe: undefined },
      { route: '/v1/me/context', method: 'GET', status: 401, category: 'malformed_bearer' as const, headers: { 'x-gymtrack-auth-probe': secret }, probe: undefined },
      { route: '/v1/me/context', method: 'GET', status: 401, category: 'invalid_token' as const, headers: { 'x-gymtrack-auth-probe': secret }, probe: undefined },
      { route: '/v1/me/context', method: 'GET', status: 200, category: undefined, headers: { 'x-gymtrack-auth-probe': secret }, probe: undefined },
      { route: '/members', method: 'GET', status: 401, category: 'missing_bearer' as const, headers: { 'x-gymtrack-auth-probe': secret }, probe: undefined },
      { route: '/v1/me/context', method: 'POST', status: 401, category: 'missing_bearer' as const, headers: { 'x-gymtrack-auth-probe': secret }, probe: undefined },
    ];
    for (const entry of cases) {
      const request = fakeRequest({ method: entry.method, path: entry.route, route: { path: entry.route }, headers: entry.headers });
      const response = fakeResponse(entry.status);
      invoke(item.telemetry, request, response);
      if (entry.category) authenticationFailures.set(request, entry.category);
      response.finish();
    }
    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords().map((record) => JSON.parse(String(record.body)) as Record<string, unknown>);
    expect(logs.map(({ probe }) => probe)).toEqual(cases.map(({ probe }) => probe));
    expect(exportedPayload(item)).not.toContain(secret);
  });

  it('keeps missing-bearer failures as application traffic when no probe secret is configured', async () => {
    const item = harness();
    const request = fakeRequest({
      method: 'GET',
      path: '/v1/me/context',
      route: { path: '/v1/me/context' },
      headers: { 'x-gymtrack-auth-probe': 'p'.repeat(32) },
    });
    const response = fakeResponse(401);
    invoke(item.telemetry, request, response);
    authenticationFailures.set(request, 'missing_bearer');
    response.finish();
    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords().map((record) => JSON.parse(String(record.body)) as Record<string, unknown>);
    expect(logs).toHaveLength(1);
    expect(logs[0]).toEqual(expect.not.objectContaining({ probe: expect.anything() }));
  });

  it('marks only the first request of an instance and reports the startup time measured when it became ready', async () => {
    let uptime = 1234.6;
    const item = harness(1, 0, undefined, () => uptime);
    item.telemetry.markInstanceReady?.();
    uptime = 90_000;
    const first = fakeResponse(200);
    const second = fakeResponse(200);
    invoke(item.telemetry, fakeRequest({ route: { path: '/health' }, path: '/health?email=private@example.test' }), first);
    invoke(item.telemetry, fakeRequest({ route: { path: '/members/:id' } }), second);
    second.finish();
    first.finish();
    await item.telemetry.flush();

    const events = item.logs.getFinishedLogRecords().map(({ body }) => JSON.parse(String(body)) as Record<string, unknown>);
    expect(events.map(({ route, instance_first_request, instance_startup_ms }) => ({
      route, instance_first_request, instance_startup_ms,
    }))).toEqual([
      { route: '/members/:id', instance_first_request: false, instance_startup_ms: undefined },
      { route: '/health', instance_first_request: true, instance_startup_ms: 1235 },
    ]);
    expect(exportedPayload(item)).not.toContain('private@example.test');
  });

  it('records one request duration, count, root span and completion log', async () => {
    const item = harness();
    const response = fakeResponse(200);
    invoke(
      item.telemetry,
      fakeRequest({ baseUrl: '/v1', route: { path: '/memberships/:id' } }),
      response,
    );
    response.finish();
    expect(await item.telemetry.flush()).toBe(true);

    const spans = item.spans.getFinishedSpans();
    expect(spans).toHaveLength(1);
    expect(spans[0]?.name).toBe('/v1/memberships/:id');
    expect(spans[0]?.parentSpanContext).toBeUndefined();
    expect(spans[0]?.attributes).toMatchObject({
      'http.request.method': 'GET',
      'http.route': '/v1/memberships/:id',
      'http.response.status_class': '2xx',
      'http.response.status_code': 200,
    });
    expect(spans[0]?.resource.attributes).toMatchObject({
      'service.name': 'gymtrack-api',
      'deployment.environment.name': 'development',
      'service.version': 'local-dev',
    });
    expect(spans[0]?.resource.attributes['service.instance.id']).toBeUndefined();

    const records = item.logs.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(records[0]).toMatchObject({ severityText: 'INFO' });
    expect(records[0]?.resource.attributes).toMatchObject({
      'service.name': 'gymtrack-api',
      'deployment.environment.name': 'development',
    });
    expect(JSON.parse(records[0]?.body as string)).toEqual({
      event: 'http.server.request.completed',
      release: 'local-dev',
      route: '/v1/memberships/:id',
      method: 'GET',
      status_class: '2xx',
      outcome: 'success',
      duration_seconds: expect.any(Number),
      instance_first_request: true,
      instance_startup_ms: expect.any(Number),
      db_transactions: 0,
      db_repeated_transactions: 0,
      db_transactions_completed: 0,
      db_transaction_failures: 0,
      db_statements: expect.any(Number),
      db_admission_ms: expect.any(Number),
      db_acquire_ms: expect.any(Number),
      auth_jwt_ms: 0,
      auth_jwks_refreshes: 0,
      auth_jwks_fetch_errors: 0,
      auth_jwks_fetch_ms: 0,
      dashboard_section_timeouts: 0,
      dashboard_section_failures: 0,
      dashboard_section_recoveries: 0,
      dashboard_sections_skipped: 0,
      dashboard_sections_cancelled: 0,
      dashboard_deadline_exceeded: 0,
      read_deadline_exceeded: 0,
      read_cancelled: 0,
      read_budget_exhausted: 0,
      read_connect_timeouts: 0,
      read_lock_timeouts: 0,
      read_statement_timeouts: 0,
      read_overshoot_ms: 0,
      db_admission_rejections: 0,
      db_connect_ms: 0,
      db_connections_opened: 0,
      db_pool_in_use_max: 0,
      db_pool_waiting_max: 0,
      trace_id: spans[0]?.spanContext().traceId,
    });

    const metrics = item.metrics.getMetrics();
    const histogram = metrics
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'http.server.request.duration');
    const histogramPoint = histogram?.dataPoints[0] as
      | {
          attributes: unknown;
          value: { count: number; buckets: { boundaries: number[] } };
        }
      | undefined;
    expect(histogramPoint?.attributes).toEqual({
      'http.request.method': 'GET',
      'http.route': '/v1/memberships/:id',
      'http.response.status_class': '2xx',
    });
    expect(histogramPoint?.value.count).toBe(1);
    expect(histogramPoint?.value.buckets.boundaries).toEqual(
      durationHistogramBoundaries,
    );

    expect(item.scheduled).toHaveLength(1);
    expect(item.scheduled[0]).toBeInstanceOf(Promise);
  });

  it('uses a distinct per-process metric writer identity without release churn', async () => {
    const first = harness();
    const second = harness();
    for (const item of [first, second]) {
      const response = fakeResponse(200);
      invoke(item.telemetry, fakeRequest({ route: { path: '/health' } }), response);
      response.finish();
      await item.telemetry.flush();
    }
    const ids = [first, second].map((item) => {
      const resource = item.metrics.getMetrics()[0]?.resource.attributes;
      expect(resource?.['service.version']).toBeUndefined();
      return resource?.['service.instance.id'];
    });
    expect(ids[0]).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/,
    );
    expect(ids[0]).not.toBe(ids[1]);
    for (const item of [first, second]) {
      expect(item.logs.getFinishedLogRecords()).toHaveLength(1);
    }
  });

  it('finalizes exactly once when finish and close both fire', async () => {
    const item = harness();
    const response = fakeResponse(201);
    invoke(item.telemetry, fakeRequest({ route: { path: '/members' } }), response);
    response.finish();
    response.close();
    response.finish();
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans()).toHaveLength(1);
    expect(item.logs.getFinishedLogRecords()).toHaveLength(1);
    expect(item.scheduled).toHaveLength(1);
  });

  it('counts observed database transactions and repeats separately for concurrent requests without trace sampling', async () => {
    const item = harness(0);
    const runRequest = async (method: string, route: string, repeat: boolean) => {
      const response = fakeResponse();
      const request = fakeRequest({ method, route: { path: route } });
      let work: Promise<void> | undefined;
      item.telemetry.middleware?.(request as never, response as never, () => {
        work = (async () => {
          await item.telemetry.traceDatabaseOperation('identity_write', async () => {});
          if (repeat) {
            await item.telemetry.traceDatabaseOperation('identity_write', async () => {
              throw new Error('rolled back');
            }).catch(() => {});
          }
          response.finish();
        })();
      });
      await work;
    };

    await Promise.all([
      runRequest('POST', '/members', true),
      runRequest('GET', '/v1/me/context', false),
    ]);
    await item.telemetry.flush();

    const events = item.logs.getFinishedLogRecords().map(({ body }) => {
      if (typeof body !== 'string') throw new Error('Expected a JSON completion event');
      return JSON.parse(body);
    });
    expect(events).toHaveLength(2);
    expect(events).toEqual(expect.arrayContaining([
      expect.objectContaining({ route: '/members', method: 'POST', db_transactions: 2, db_repeated_transactions: 1 }),
      expect.objectContaining({ route: '/v1/me/context', method: 'GET', db_transactions: 1, db_repeated_transactions: 0 }),
    ]));
    expect(events.every((event) => !Object.hasOwn(event, 'trace_id'))).toBe(true);
    expect(item.spans.getFinishedSpans()).toHaveLength(0);
  });

  it('classifies an aborted connection once and never as a completed 2xx', async () => {
    const item = harness();
    const response = fakeResponse(200);
    invoke(item.telemetry, fakeRequest({ route: { path: '/members' } }), response);
    response.writableEnded = true;
    response.close();
    response.finish();
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans()).toHaveLength(1);
    expect(item.spans.getFinishedSpans()[0]?.attributes).toMatchObject({
      'http.response.status_class': 'aborted',
    });
    expect(item.spans.getFinishedSpans()[0]?.status.code).toBe(2);
    const records = item.logs.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0]?.body as string)).toMatchObject({
      event: 'http.server.request.completed',
      status_class: 'aborted',
      outcome: 'aborted',
      db_transactions: 0,
      db_transactions_completed: 0,
      db_transaction_failures: 0,
      db_statements: expect.any(Number),
      db_admission_ms: expect.any(Number),
      db_acquire_ms: expect.any(Number),
      auth_jwt_ms: 0,
      auth_jwks_refreshes: 0,
      auth_jwks_fetch_errors: 0,
      auth_jwks_fetch_ms: 0,
      dashboard_section_timeouts: 0,
      dashboard_section_failures: 0,
      dashboard_section_recoveries: 0,
      dashboard_sections_skipped: 0,
      dashboard_sections_cancelled: 0,
      dashboard_deadline_exceeded: 0,
      read_deadline_exceeded: 0,
      read_cancelled: 0,
      read_budget_exhausted: 0,
      read_connect_timeouts: 0,
      read_lock_timeouts: 0,
      read_statement_timeouts: 0,
      read_overshoot_ms: 0,
      db_admission_rejections: 0,
    });
    const histogram = item.metrics
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'http.server.request.duration');
    const point = histogram?.dataPoints[0] as
      | { attributes: Record<string, unknown> }
      | undefined;
    expect(point?.attributes['http.response.status_class']).toBe('aborted');
  });

  it('summarizes statements, admission, acquisition and JWT phases without values', async () => {
    const item = harness(1);
    setActiveTelemetryRuntime(item.telemetry);
    const response = fakeResponse(200);
    let handler: Promise<void> | undefined;
    item.telemetry.middleware?.(fakeRequest({ headers: { authorization: 'Bearer private-token' } }) as never, response as never, () => {
      handler = (async () => {
        recordRequestMetric('auth_jwt_ms', 12.34);
        recordRequestMetric('auth_jwks_refreshes', 1);
        await runTimedDatabaseTransaction('identity_read', (callback, admitted) => {
          admitted();
          return callback(null);
        }, async () => {
          countDatabaseStatement();
          countDatabaseStatement();
        });
        countDatabaseStatement();
      })();
    });
    await handler;
    response.finish();
    await item.telemetry.flush();
    setActiveTelemetryRuntime(undefined);

    const completion = item.logs.getFinishedLogRecords()
      .map(({ body }) => JSON.parse(body as string))
      .find(({ event }) => event === 'http.server.request.completed');
    expect(completion).toMatchObject({
      db_transactions: 1,
      db_statements: 3,
      auth_jwt_ms: 12.3,
      auth_jwks_refreshes: 1,
    });
    expect(completion.db_admission_ms).toBeGreaterThanOrEqual(0);
    expect(completion.db_acquire_ms).toBeGreaterThanOrEqual(completion.db_admission_ms);
    const transaction = item.spans.getFinishedSpans().find((span) => span.name === 'db.transaction.identity_read');
    expect(transaction?.attributes['gymtrack.db.statements']).toBe(2);
    expect(transaction?.attributes['gymtrack.db.admission_ms']).toEqual(expect.any(Number));
    expect(exportedPayload(item)).not.toContain('private-token');
  });

  it('attributes resumed SQL and transaction spans to each queued HTTP request', async () => {
    const item = harness(1);
    setActiveTelemetryRuntime(item.telemetry);
    const queue = new ReadAdmission();
    const hold = deferred();
    const requests = Array.from({ length: 6 }, (_, index) => {
      const response = fakeResponse();
      let pending: Promise<unknown> | undefined;
      item.telemetry.middleware?.(fakeRequest() as never, response as never, () => {
        recordRequestMetric('auth_jwt_ms', index + 1);
        pending = runTimedDatabaseTransaction('identity_read', (callback, admitted) =>
          queue.run(async (work) => {
            await hold.promise;
            return work({} as never);
          }, callback, undefined, admitted), async () => {
          for (let n = 0; n <= index; n++) countDatabaseStatement();
        });
      });
      if (!pending) throw new Error("Middleware did not start request");
      return pending.then(() => response.finish());
    });
    hold.resolve();
    await Promise.all(requests);
    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords().map(({ body }) => JSON.parse(body as string));
    expect(logs).toHaveLength(6);
    const spans = item.spans.getFinishedSpans();
    for (const log of logs) {
      const sameTrace = spans.filter((span) => span.spanContext().traceId === log.trace_id);
      const transaction = sameTrace.find((span) => span.name === 'db.transaction.identity_read');
      const root = sameTrace.find((span) => !span.parentSpanContext);
      expect(transaction?.parentSpanContext?.spanId).toBe(root?.spanContext().spanId);
      expect(transaction?.attributes['gymtrack.db.statements']).toBe(log.auth_jwt_ms);
      expect(log.db_statements).toBe(log.auth_jwt_ms);
    }
  });

  it('reports an expired checkout as pending until its driver rollback settles', async () => {
    const item = harness(0);
    setActiveTelemetryRuntime(item.telemetry);
    const response = fakeResponse(503);
    const service = Object.create(DatabaseService.prototype) as DatabaseService;
    const release = deferred();
    const work = vi.fn();
    Object.assign(service, { readDb: {
      transaction: async (callback: (tx: object) => Promise<void>) => {
        await release.promise;
        return callback({});
      },
    } });
    let read: Promise<unknown> | undefined;
    item.telemetry.middleware?.(fakeRequest({}) as never, response as never, () => {
      read = service.withIdentity('user', work, undefined, {
        acquisitionTimeoutMs: 15, statementTimeoutMs: 5000, lockTimeoutMs: 1000,
        signal: new AbortController().signal,
      });
    });
    await expect(read).rejects.toMatchObject({ code: 'ETIMEDOUT' });
    response.finish();
    release.resolve();
    await new Promise<void>((resolve) => setImmediate(resolve));
    await item.telemetry.flush();
    const events = item.logs.getFinishedLogRecords().map(({ body }) => JSON.parse(body as string));
    expect(events).toContainEqual(expect.objectContaining({
      event: 'http.server.request.completed', outcome: 'timeout', db_transactions_completed: 0,
      db_acquire_ms: expect.any(Number),
    }));
    expect(events.find((event) => event.event === 'http.server.request.completed')?.db_acquire_ms).toBeGreaterThan(0);
    expect(events).toContainEqual(expect.objectContaining({
      event: 'http.server.request.db_transaction.settled_after_close',
    }));
    expect(work).not.toHaveBeenCalled();
  });

  it('keeps phase helpers inert while telemetry is disabled', () => {
    setActiveTelemetryRuntime(undefined);
    expect(() => {
      countDatabaseStatement();
      recordRequestMetric('auth_jwt_ms', 5);
    }).not.toThrow();
  });

  it.each([
    { status: 200, statusClass: 'aborted', outcome: 'aborted' },
    { status: 408, statusClass: '4xx', outcome: 'timeout' },
    { status: 504, statusClass: '5xx', outcome: 'timeout' },
    { status: 503, statusClass: '5xx', outcome: 'timeout' },
    { status: 500, statusClass: '5xx', outcome: 'error' },
  ])('records $outcome DB work before and after closing with status $status', async ({
    status, statusClass, outcome,
  }) => {
    const item = harness(0);
    setActiveTelemetryRuntime(item.telemetry);
    const response = fakeResponse(status);
    const request = fakeRequest({
      path: '/members/private-user-id?email=private@example.test',
      headers: { authorization: 'Bearer private-token', 'x-organization-id': 'private-org-id' },
      body: { email: 'private@example.test' },
    });
    const pendingCommit = deferred();
    const committing = deferred();
    let handler: Promise<void> | undefined;
    item.telemetry.middleware?.(request as never, response as never, () => {
      handler = (async () => {
        await runTimedDatabaseTransaction('identity_read', (callback) => callback(null), async () => {
          if (status !== 503 && status !== 500) return;
          const reason = status === 503 ? 'statement timeout' : 'user request';
          const cause = Object.assign(new Error(`canceling statement due to ${reason}`), { code: '57014' });
          throw new Error('private-sql-parameter', { cause });
        }).catch(() => {});
        await runTimedDatabaseTransaction('identity_read', async (callback) => {
          await callback(null);
          committing.resolve();
          await pendingCommit.promise;
          throw new Error('private-sql-parameter');
        }, async () => {}).catch(() => {});
        await runTimedDatabaseTransaction('identity_write', (callback) => callback(null), async () => {});
      })();
    });

    await committing.promise;
    let now = process.hrtime.bigint();
    const clock = vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => now);
    if (outcome === 'aborted') response.close();
    else response.finish();
    response.close();
    await item.telemetry.flush();

    const events = () => item.logs.getFinishedLogRecords().map(({ body }) => {
      if (typeof body !== 'string') throw new Error('Expected a JSON log event');
      return JSON.parse(body);
    });
    const atClose = events();
    now += 37_000_000n;
    pendingCommit.resolve();
    await handler;
    clock.mockRestore();
    await item.telemetry.flush();

    const completion = {
      release: 'local-dev',
      route: 'unmatched',
      method: 'GET',
      status_class: statusClass,
      outcome,
    };
    expect(atClose.filter(({ event }) => event !== 'http.server.error')).toEqual([{
      ...completion,
      event: 'http.server.request.completed',
      duration_seconds: expect.any(Number),
      instance_first_request: true,
      instance_startup_ms: expect.any(Number),
      db_transactions: 2,
      db_repeated_transactions: 1,
      db_transactions_completed: 1,
      db_transaction_failures: status === 503 || status === 500 ? 1 : 0,
      db_statements: expect.any(Number),
      db_admission_ms: expect.any(Number),
      db_acquire_ms: expect.any(Number),
      auth_jwt_ms: 0,
      auth_jwks_refreshes: 0,
      auth_jwks_fetch_errors: 0,
      auth_jwks_fetch_ms: 0,
      dashboard_section_timeouts: 0,
      dashboard_section_failures: 0,
      dashboard_section_recoveries: 0,
      dashboard_sections_skipped: 0,
      dashboard_sections_cancelled: 0,
      dashboard_deadline_exceeded: 0,
      read_deadline_exceeded: 0,
      read_cancelled: 0,
      read_budget_exhausted: 0,
      read_connect_timeouts: 0,
      read_lock_timeouts: 0,
      read_statement_timeouts: 0,
      read_overshoot_ms: 0,
      db_admission_rejections: 0,
      db_connect_ms: 0,
      db_connections_opened: 0,
      db_pool_in_use_max: 0,
      db_pool_waiting_max: 0,
    }]);

    const earlyFailures = status === 503 || status === 500 ? 1 : 0;
    const lateFacts = (transactions: number) => ({
      db_transactions: transactions,
      db_repeated_transactions: 1,
      db_transactions_completed: transactions,
      db_transaction_failures: earlyFailures + 1,
      db_timed_out: status === 503,
    });
    expect(events().filter(({ event }) => event === 'http.server.request.db_transaction.settled_after_close')).toEqual([
      expect.objectContaining({
        ...completion,
        ...lateFacts(2),
        event: 'http.server.request.db_transaction.settled_after_close',
        db_operation: 'identity_read',
        db_started_after_close: false,
        db_post_close_settlement_ms: 37,
      }),
      expect.objectContaining({
        ...completion,
        ...lateFacts(3),
        event: 'http.server.request.db_transaction.settled_after_close',
        db_operation: 'identity_write',
        db_started_after_close: true,
        db_post_close_settlement_ms: 37,
      }),
    ]);
    expect(exportedPayload(item)).not.toMatch(/private-|private@example|canceling statement/);
  });

  it.each([
    { close: 'disconnect', status: 200, late: 'timeout' },
    { close: 'deadline', status: 503, late: 'failure' },
    { close: 'finish', status: 200, late: 'success' },
    { close: 'disconnect', status: 200, late: 'cancelled' },
  ] as const)('refreshes database facts when a transaction settles after $close with a late $late', async ({ close, status, late }) => {
    const item = harness(0);
    setActiveTelemetryRuntime(item.telemetry);
    const response = fakeResponse(status);
    const started = deferred();
    const release = deferred();
    let handler: Promise<void> | undefined;
    item.telemetry.middleware?.(fakeRequest({ path: '/members/private-user-id' }) as never, response as never, () => {
      handler = runTimedDatabaseTransaction('identity_read', (callback) => callback(null), async () => {
        started.resolve();
        await release.promise;
        recordRequestMetric('dashboard_section_timeouts', late === 'timeout' ? 1 : 0);
        recordRequestMetric('dashboard_section_failures', late === 'failure' ? 1 : 0);
        recordRequestMetric('dashboard_sections_cancelled', late === 'cancelled' ? 1 : 0);
        if (late === 'timeout') {
          throw Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' });
        }
        if (late === 'failure') throw new Error('private-sql-parameter');
        if (late === 'cancelled') throw new DOMException('private-sql-parameter', 'AbortError');
      }).catch(() => {});
    });
    await started.promise;
    if (close !== 'disconnect') response.finish();
    response.close();
    await item.telemetry.flush();
    release.resolve();
    await handler;
    await item.telemetry.flush();

    const events = item.logs.getFinishedLogRecords().map(({ body }) => JSON.parse(body as string));
    const completed = events.filter(({ event }) => event === 'http.server.request.completed');
    const settled = events.filter(({ event }) => event === 'http.server.request.db_transaction.settled_after_close');
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      status_class: close === 'disconnect' ? 'aborted' : close === 'deadline' ? '5xx' : '2xx',
      db_transactions_completed: 0, db_transaction_failures: 0,
      dashboard_section_timeouts: 0, dashboard_section_failures: 0, dashboard_section_recoveries: 0, dashboard_sections_cancelled: 0,
    });
    expect(settled).toEqual([expect.objectContaining({
      route: completed[0].route, method: 'GET', status_class: completed[0].status_class, outcome: completed[0].outcome,
      db_operation: 'identity_read',
      db_started_after_close: false,
      db_transactions: 1,
      db_transactions_completed: 1,
      db_transaction_failures: late === 'success' ? 0 : 1,
      db_timed_out: late === 'timeout',
      dashboard_section_timeouts: late === 'timeout' ? 1 : 0,
      dashboard_section_failures: late === 'failure' ? 1 : 0,
      dashboard_section_recoveries: 0,
      dashboard_sections_cancelled: late === 'cancelled' ? 1 : 0,
    })]);
    expect(settled[0]).not.toHaveProperty('duration_seconds');
    expect(exportedPayload(item)).not.toMatch(/private-|canceling statement/);
  });

  it('does not emit an error event for an expected 4xx response', async () => {
    const item = harness();
    const response = fakeResponse(404);
    invoke(
      item.telemetry,
      fakeRequest({ route: { path: '/members/:id' } }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    const records = item.logs.getFinishedLogRecords();
    expect(records).toHaveLength(1);
    expect(JSON.parse(records[0]?.body as string)).toMatchObject({
      event: 'http.server.request.completed',
      status_class: '4xx',
      outcome: 'denied',
    });
  });

  it('uses the unmatched fallback instead of a raw path', async () => {
    const item = harness();
    const response = fakeResponse(200);
    invoke(
      item.telemetry,
      fakeRequest({
        path: '/members/synthetic-canary-member?email=canary@example.test',
      }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans()[0]?.name).toBe('unmatched');
    expect(exportedPayload(item)).not.toContain('synthetic-canary-member');
    expect(exportedPayload(item)).not.toContain('canary@example.test');
  });

  it('emits one sanitized error event for a 5xx response', async () => {
    const item = harness();
    const response = fakeResponse(503);
    invoke(
      item.telemetry,
      fakeRequest({
        baseUrl: '/v1',
        route: { path: '/members/:id' },
        headers: {
          authorization: 'Bearer canary-jwt-token',
          baggage: 'synthetic-secret=canary-baggage',
        },
        body: { email: 'canary@example.test' },
      }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    const records = item.logs.getFinishedLogRecords();
    expect(
      records.map((record) => JSON.parse(record.body as string).event),
    ).toEqual(['http.server.error', 'http.server.request.completed']);
    expect(JSON.parse(records[1]?.body as string)).toMatchObject({ status_class: '5xx', outcome: 'error' });
    expect(records[0]).toMatchObject({ severityText: 'ERROR', severityNumber: 17 });
    expect(JSON.parse(records[0]?.body as string)).toEqual({
      event: 'http.server.error',
      service: 'gymtrack-api',
      environment: 'development',
      release: 'local-dev',
      route: '/v1/members/:id',
      method: 'GET',
      status: 503,
      status_class: '5xx',
      error_category: 'unexpected_5xx',
      error_name: 'UnexpectedServerError',
      trace_id: expect.stringMatching(/^[0-9a-f]{32}$/),
    });
    const payload = exportedPayload(item);
    for (const canary of [
      'canary-jwt-token',
      'canary-baggage',
      'canary@example.test',
    ]) {
      expect(payload, canary).not.toContain(canary);
    }
  });
});

describe('telemetry trace trust boundary', () => {
  it('continues only fresh signed web parents and keeps sampling local', async () => {
    const key = 'test-only-signing-key'.repeat(2);
    const traceId = '1'.repeat(32);
    const spanId = '2'.repeat(16);
    const traceparent = `00-${traceId}-${spanId}-00`;
    const caller = 'web.context';
    const sign = (time: number) => {
      const mac = createHmac('sha256', key).update(`${time}.${caller}.${traceparent}`).digest('hex');
      return { traceparent, 'x-gymtrack-caller': caller, 'x-gymtrack-trace-signature': `${time}.${mac}` };
    };
    const item = harness(1, 0, key);
    const valid = sign(Date.now());
    for (const headers of [valid, { ...valid, 'x-gymtrack-caller': 'web.admin' }, sign(Date.now() - 120_000)]) {
      const response = fakeResponse();
      invoke(item.telemetry, fakeRequest({ headers }), response);
      response.finish();
    }
    await item.telemetry.flush();
    const spans = item.spans.getFinishedSpans();
    expect(spans).toHaveLength(3);
    expect(spans[0]?.spanContext().traceId).toBe(traceId);
    expect(spans[0]?.parentSpanContext?.spanId).toBe(spanId);
    expect(spans[0]?.attributes['gymtrack.caller']).toBe(caller);
    for (const span of spans.slice(1)) {
      expect(span.parentSpanContext).toBeUndefined();
      expect(span.attributes['gymtrack.caller']).toBeUndefined();
    }
    expect(exportedPayload(item)).not.toContain(key);
  });

  it('ignores inbound trace and baggage context and generates a local root trace', async () => {
    const item = harness(1);
    const attackerTraceId = '11111111111111111111111111111111';
    const response = fakeResponse(200);
    invoke(
      item.telemetry,
      fakeRequest({
        route: { path: '/health' },
        headers: {
          traceparent: `00-${attackerTraceId}-2222222222222222-01`,
          tracestate: 'vendor=canary-tracestate',
          baggage: 'synthetic-secret=canary-baggage',
        },
      }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    const span = item.spans.getFinishedSpans()[0];
    expect(span?.spanContext().traceId).not.toBe(attackerTraceId);
    expect(span?.parentSpanContext).toBeUndefined();
    const payload = exportedPayload(item);
    expect(payload).not.toContain('canary-tracestate');
    expect(payload).not.toContain('canary-baggage');
    expect(payload).not.toContain(attackerTraceId);
  });

  it('does not let an inbound sampled flag force collection', async () => {
    const item = harness(0);
    const response = fakeResponse(200);
    invoke(
      item.telemetry,
      fakeRequest({
        route: { path: '/health' },
        headers: {
          traceparent:
            '00-11111111111111111111111111111111-2222222222222222-01',
        },
      }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans()).toHaveLength(0);
    expect(item.logs.getFinishedLogRecords()).toHaveLength(1);
    const histogram = item.metrics
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'http.server.request.duration');
    const point = histogram?.dataPoints[0] as
      | { value: { count: number } }
      | undefined;
    expect(point?.value.count).toBe(1);
  });

  it('accepts signed callers for web reads and allowlisted actions', async () => {
    const key = 'test-only-signing-key'.repeat(2);
    const requests = [
      ['web.memberimports', 'GET', '/member-imports'],
      ['web.announcements', 'GET', '/announcements'],
      ['web.profilephotos', 'GET', '/profile-photos/me'],
      ['web.subscription', 'GET', '/subscription'],
      ['web.members.register', 'POST', '/members/register-and-collect'],
      ['web.members.create', 'POST', '/members'],
      ['web.deadlines.renew', 'POST', '/membership-deadlines/:id/renewal'],
      ['web.payments.collect', 'POST', '/payments'],
      ['web.memberimports.undo', 'POST', '/member-imports/drafts/:draftId/undo'],
      ['web.payments.reverse', 'POST', '/payments/:id/reversals'],
      ['web.staff.create', 'POST', '/staff'],
      ['web.staff.deactivate', 'POST', '/staff/:id/deactivate'],
      ['web.closures.preview', 'POST', '/closures/preview'],
      ['web.offers', 'GET', '/offers'],
      ['web.receipts', 'GET', '/receipts'],
      ['web.offers.state', 'PUT', '/offers/:offerId/state'],
      ['web.admin.write', 'POST', '/v1/admin/organizations/example/approve'],
      ['web.credentials.change', 'POST', '/v1/me/password-change'],
      ['web.memberships.coveragebatchpreview', 'POST', '/memberships/coverage-batch/preview'],
      ['web.memberships.coveragebatch', 'POST', '/memberships/coverage-batch'],
    ] as const;
    const item = harness(1, 0, key);
    for (const [index, [caller, method, route]] of requests.entries()) {
      const traceId = (index + 1).toString(16).padStart(32, '0');
      const spanId = '2'.repeat(16);
      const traceparent = `00-${traceId}-${spanId}-00`;
      const time = Date.now();
      const mac = createHmac('sha256', key).update(`${time}.${caller}.${traceparent}`).digest('hex');
      const response = fakeResponse();
      invoke(
        item.telemetry,
        fakeRequest({
          method,
          path: route,
          route: { path: route },
          headers: {
            traceparent,
            'x-gymtrack-caller': caller,
            'x-gymtrack-trace-signature': `${time}.${mac}`,
          },
        }),
        response,
      );
      response.finish();
    }
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans().map((span) => span.attributes['gymtrack.caller']))
      .toEqual(requests.map(([caller]) => caller));
  });

  it('rejects a signed caller outside the API allowlist', async () => {
    const key = 'test-only-signing-key'.repeat(2);
    const caller = 'web.members.register_freeform';
    const traceId = '1'.repeat(32);
    const spanId = '2'.repeat(16);
    const traceparent = `00-${traceId}-${spanId}-00`;
    const time = Date.now();
    const mac = createHmac('sha256', key).update(`${time}.${caller}.${traceparent}`).digest('hex');
    const item = harness(1, 0, key);
    const response = fakeResponse();
    invoke(
      item.telemetry,
      fakeRequest({
        method: 'POST',
        path: '/members/register-and-collect',
        route: { path: '/members/register-and-collect' },
        headers: {
          traceparent,
          'x-gymtrack-caller': caller,
          'x-gymtrack-trace-signature': `${time}.${mac}`,
        },
      }),
      response,
    );
    response.finish();
    await item.telemetry.flush();

    const span = item.spans.getFinishedSpans()[0];
    expect(span?.parentSpanContext).toBeUndefined();
    expect(span?.attributes['gymtrack.caller']).toBeUndefined();
  });
});

describe('telemetry route sampling', () => {
  it('samples application requests and excludes health probes by default', async () => {
    const item = harness(1, 0, undefined, undefined, 0);
    for (const [path, route] of [
      ['/health', '/health'],
      ['/v1/health/database', '/v1/health/database'],
      ['/members', '/members'],
    ] as const) {
      const response = fakeResponse();
      invoke(item.telemetry, fakeRequest({ path, route: { path: route } }), response);
      response.finish();
    }
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans().map((span) => span.attributes['http.route'])).toEqual(['/members']);
    const logs = item.logs.getFinishedLogRecords().map((record) => JSON.parse(record.body as string));
    expect(logs.find((log) => log.route === '/members')?.trace_id).toMatch(/^[0-9a-f]{32}$/);
    expect(
      logs
        .filter((log) => log.route !== '/members')
        .every((log) => !Object.hasOwn(log, 'trace_id')),
    ).toBe(true);
  });

  it('applies the configured health ratio independently from application requests', async () => {
    const item = harness(0, 0, undefined, undefined, 1);
    for (const [path, route] of [
      ['/health', '/health'],
      ['/members', '/members'],
    ] as const) {
      const response = fakeResponse();
      invoke(item.telemetry, fakeRequest({ path, route: { path: route } }), response);
      response.finish();
    }
    await item.telemetry.flush();

    expect(item.spans.getFinishedSpans().map((span) => span.attributes['http.route'])).toEqual(['/health']);
  });
});

describe('telemetry flushing', () => {
  it('coalesces concurrent flushes without rejecting callers', async () => {
    const item = harness();
    const response = fakeResponse(200);
    invoke(item.telemetry, fakeRequest({ route: { path: '/health' } }), response);
    response.finish();
    await item.telemetry.flush();

    const results = await Promise.all([
      item.telemetry.flush(),
      item.telemetry.flush(),
      item.telemetry.flush(),
    ]);
    expect(results).toEqual([true, true, true]);
  });

  it('throttles normal request flushes on a warm instance while errors and explicit flushes run immediately', async () => {
    const item = harness(1, 15_000);
    let now = 1_000_000;
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now);
    const request = (status: number) => {
      const response = fakeResponse(status);
      invoke(item.telemetry, fakeRequest({ route: { path: '/health' } }), response);
      response.finish();
    };
    try {
      request(200);
      expect(item.scheduled).toHaveLength(1);
      request(204);
      expect(item.scheduled).toHaveLength(1);
      now += 14_999;
      request(404);
      expect(item.scheduled).toHaveLength(1);
      now += 1;
      request(200);
      expect(item.scheduled).toHaveLength(2);
      request(503);
      expect(item.scheduled).toHaveLength(3);
      expect(await item.telemetry.flush()).toBe(true);
      expect(item.scheduled).toHaveLength(3);
    } finally {
      clock.mockRestore();
    }
  });

  it('bounds a hanging provider flush', async () => {
    vi.useFakeTimers();
    const hanging = flushTelemetryProviders(
      [{ forceFlush: () => new Promise<void>(() => {}) }],
      10,
    );
    await vi.advanceTimersByTimeAsync(10);
    expect(await hanging).toEqual({ ok: false, failure: 'timeout' });
    vi.useRealTimers();
  });

  it('reports a rejected provider flush without throwing', async () => {
    await expect(
      flushTelemetryProviders(
        [
          {
            forceFlush: async () => {
              throw new Error('canary export rejection');
            },
          },
        ],
        1000,
      ),
    ).resolves.toEqual({ ok: false, failure: 'rejected' });
  });

  it('stays fail-open when waitUntil is unavailable outside a Vercel request', async () => {
    const spans = new InMemorySpanExporter();
    const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(settings(), {
      exporters: { trace: spans, metric: metrics, log: logs },
      waitUntil: () => {
        throw new Error('waitUntil is only available in a request context');
      },
    });
    harnesses.push({ telemetry, spans, metrics, logs, scheduled: [] });
    const response = fakeResponse(200);
    expect(() =>
      invoke(telemetry, fakeRequest({ route: { path: '/health' } }), response),
    ).not.toThrow();
    response.finish();
    expect(await telemetry.flush()).toBe(true);
    expect(logs.getFinishedLogRecords()).toHaveLength(1);
    expect(spans.getFinishedSpans()).toHaveLength(1);
  });
});
describe('telemetry concurrent flush coverage', () => {
  it('keeps B’s waitUntil promise pending until the export containing B settles', async () => {
    const traceExporter = {
      pending: [] as Array<(result: { code: number }) => void>,
      batches: [] as string[][],
      export(spans: Array<{ name: string }>, callback: (result: { code: number }) => void) {
        this.batches.push(spans.map((span) => span.name));
        this.pending.push(callback);
      },
      forceFlush() {
        return Promise.resolve();
      },
      shutdown() {
        return Promise.resolve();
      },
      releaseAll() {
        while (this.pending.length > 0) this.pending.shift()?.({ code: 0 });
      },
    };
    const logExporter = {
      batches: [] as Array<Array<{ event: string; route: string }>>,
      export(logs: Array<{ body: string }>, callback: (result: { code: number }) => void) {
        this.batches.push(logs.map((log) => JSON.parse(log.body)));
        callback({ code: 0 });
      },
      forceFlush() {
        return Promise.resolve();
      },
      shutdown() {
        return Promise.resolve();
      },
    };
    const metricExporter = {
      batches: [] as Array<Array<{ name: string; points: Array<{ attributes: Record<string, unknown>; count: number }> }>>,
      export(
        metrics: {
          scopeMetrics: Array<{
            metrics: Array<{ descriptor: { name: string }; dataPoints: Array<{ attributes?: Record<string, unknown>; value?: { count?: number } | number; count?: number }> }>;
          }>;
        },
        callback: (result: { code: number }) => void,
      ) {
        this.batches.push(
          metrics.scopeMetrics.flatMap((scope) =>
            scope.metrics.map((metric) => ({
              name: metric.descriptor.name,
              points: metric.dataPoints.map((point) => ({
                attributes: point.attributes ?? {},
                count:
                  typeof point.value === 'number'
                    ? point.value
                    : point.value?.count ?? point.count ?? 0,
              })),
            })),
          ),
        );
        callback({ code: 0 });
      },
      forceFlush() {
        return Promise.resolve();
      },
      shutdown() {
        return Promise.resolve();
      },
    };

    const scheduled: Promise<unknown>[] = [];
    const second = createTelemetry(settings(), {
      exporters: {
        trace: traceExporter as never,
        metric: metricExporter as never,
        log: logExporter as never,
      },
      waitUntil: (promise) => scheduled.push(promise),
      backgroundFlushIntervalMillis: 0,
    });
    harnesses.push({ telemetry: second, spans: undefined as never, metrics: undefined as never, logs: undefined as never, scheduled });

    const waitForPending = async (target: number) => {
      const deadline = Date.now() + 1000;
      while (traceExporter.pending.length < target && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 0));
      }
    };

    const responseA = fakeResponse(200);
    invoke(second, fakeRequest({ route: { path: '/health' } }), responseA);
    responseA.finish();
    await waitForPending(1);
    expect(traceExporter.batches).toHaveLength(1);

    const responseB = fakeResponse(200);
    invoke(second, fakeRequest({ baseUrl: '/v1', route: { path: '/health' } }), responseB);
    responseB.finish();
    await waitForPending(1);

    let resolvedB = false;
    void scheduled[1]?.then(() => {
      resolvedB = true;
    });

    traceExporter.releaseAll();
    await waitForPending(1);
    expect(resolvedB).toBe(false);

    traceExporter.releaseAll();
    const deadline = Date.now() + 1000;
    while (!resolvedB && Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
    expect(resolvedB).toBe(true);

    expect(traceExporter.batches[0]).toEqual(['/health']);
    expect(traceExporter.batches[1]).toEqual(['/v1/health']);
    expect(logExporter.batches).toMatchObject([
      [{ event: 'http.server.request.completed', route: '/health' }],
      [{ event: 'http.server.request.completed', route: '/v1/health' }],
    ]);
    const counterMetric = metricExporter.batches[1]?.find(
      (metric) => metric.name === 'gymtrack.http.server.request.count',
    );
    expect(counterMetric?.points.some((point) => point.attributes['http.route'] === '/v1/health' && point.count === 1)).toBe(true);

    await second.shutdown();
  });
});

describe('telemetry middleware context propagation, dedupe and canary matrix', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
    vi.restoreAllMocks();
  });

  it('links DB child spans and real filter error logs to the active HTTP trace without duplicates or canary leaks', async () => {
    const item = harness();
    setActiveTelemetryRuntime(item.telemetry);
    const request = fakeRequest({
      method: 'POST',
      route: { path: '/members' },
      path: '/members?secret=canary-query-token',
      headers: {
        authorization: 'Bearer canary-jwt-token',
        cookie: 'session=canary-cookie-val',
        'x-vercel-protection-bypass': 'canary-vercel-bypass-secret',
      },
    });
    const response = fakeResponse(503);
    const filterResponse = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => filterResponse,
      }),
    };

    const { CustomerDomainExceptionFilter } = await import(
      '../customer-domain/errors/customer-domain.filter.js'
    );
    const { runObservedDatabaseTransaction } = await import('./telemetry.database.js');

    let handlerPromise: Promise<void> | undefined;
    item.telemetry.middleware?.(request as never, response as never, () => {
      handlerPromise = (async () => {
        try {
          await runObservedDatabaseTransaction('identity_write', async () => {
            const inner = Object.assign(
              new Error(
                'canary-nested-cause Youssef Canary SELECT * FROM members WHERE email=canary@example.com phone=+212612345678',
              ),
              { code: '53300' },
            );
            const outer = new Error(
              'canary-raw-sql-error user=11111111-2222-3333-4444-555555555555',
              { cause: inner },
            );
            outer.stack = 'Error: canary-raw-sql-error\n    at /canary-stack-frame/service.ts:42:9';
            throw outer;
          });
        } catch (error) {
          new CustomerDomainExceptionFilter().catch(error, host as never);
          response.finish();
        }
      })();
    });

    await handlerPromise;
    await item.telemetry.flush();

    expect(filterResponse.setHeader).toHaveBeenCalledWith(
      'Cache-Control',
      'private, no-store',
    );
    expect(filterResponse.status).toHaveBeenCalledWith(503);
    expect(filterResponse.json).toHaveBeenCalledWith({
      statusCode: 503,
      error: 'Service Unavailable',
      code: 'SERVICE_UNAVAILABLE',
      message: 'Service temporarily unavailable',
    });

    const spans = item.spans.getFinishedSpans();
    const httpSpan = spans.find((span) => span.name === '/members');
    const dbSpan = spans.find((span) => span.name === 'db.transaction.identity_write');
    expect(httpSpan).toBeDefined();
    expect(dbSpan).toBeDefined();
    expect(dbSpan?.spanContext().traceId).toBe(httpSpan?.spanContext().traceId);
    expect(dbSpan?.parentSpanContext?.spanId).toBe(httpSpan?.spanContext().spanId);
    expect(dbSpan?.attributes['db.system']).toBe('postgresql');
    expect(dbSpan?.attributes['db.operation.name']).toBe('identity_write');
    expect(dbSpan?.attributes['gymtrack.db.outcome']).toBe('error');

    const dbCountMetric = item.metrics
      .getMetrics()
      .flatMap((resource) => resource.scopeMetrics)
      .flatMap((scope) => scope.metrics)
      .find((metric) => metric.descriptor.name === 'gymtrack.db.transaction.count');
    expect(dbCountMetric?.dataPoints[0]?.attributes['db.operation.name']).toBe('identity_write');

    const logs = item.logs.getFinishedLogRecords();
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ severityText: 'INFO' });
    expect(logs[0]).toMatchObject({ severityText: 'ERROR', severityNumber: 17 });
    const rawBody = typeof logs[0]?.body === 'string' ? logs[0].body : '';
    const errorPayload = JSON.parse(rawBody) as Record<string, unknown>;
    expect(errorPayload.event).toBe('http.server.error');
    expect(errorPayload.error_category).toBe('customer_domain_unexpected');
    expect(errorPayload.error_code).toBe('SERVICE_UNAVAILABLE');
    expect(errorPayload.error_name).toBe('PostgresError');
    expect(errorPayload.pg_code).toBe('53300');
    expect(errorPayload.trace_id).toBe(httpSpan?.spanContext().traceId);

    const serialized = JSON.stringify({
      spans: spans.map((span) => ({
        name: span.name,
        attributes: span.attributes,
        status: span.status,
        resource: span.resource.attributes,
      })),
      metrics: item.metrics.getMetrics(),
      logs: logs.map((record) => ({
        body: record.body,
        attributes: record.attributes,
        resource: record.resource.attributes,
      })),
    });

    for (const canary of [
      'canary-query-token',
      'canary-jwt-token',
      'canary-cookie-val',
      'canary-vercel-bypass-secret',
      'Youssef Canary',
      'canary-nested-cause',
      'canary-stack-frame',
      'canary-raw-sql-error',
      'SELECT * FROM members',
      'canary@example.com',
      '+212612345678',
      '11111111-2222-3333-4444-555555555555',
      'obs-101',
    ]) {
      expect(serialized).not.toContain(canary);
    }
  });

  it('emits middleware fallback 5xx when filter reporter throws', async () => {
    const item = harness();
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => {
        throw new Error('reporter boom');
      },
      traceDatabaseOperation: async (_operation, work) => work(() => undefined),
    });
    const { reportFilterUnexpectedError } = await import('./telemetry.errors.js');
    const request = fakeRequest({ method: 'GET', route: { path: '/members' } });
    const response = fakeResponse(500);

    item.telemetry.middleware?.(request as never, response as never, () => {
      reportFilterUnexpectedError({
        request,
        status: 500,
        errorCategory: 'customer_domain_unexpected',
        errorCode: 'INTERNAL_ERROR',
      });
      response.finish();
    });

    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords();
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ severityText: 'INFO' });
    expect(logs[0]).toMatchObject({ severityText: 'ERROR', severityNumber: 17 });
    const rawBody = typeof logs[0]?.body === 'string' ? logs[0].body : '';
    expect(JSON.parse(rawBody)).toMatchObject({
      event: 'http.server.error',
      error_category: 'unexpected_5xx',
      error_name: 'UnexpectedServerError',
    });
  });

  it('calls next once if middleware setup or context entry throws and tolerates finish/close instrumentation errors', async () => {
    const item = harness();
    const { context, trace } = await import('@opentelemetry/api');
    vi.spyOn(trace, 'setSpan').mockImplementationOnce(() => {
      throw new Error('setup boom');
    });

    const next = vi.fn();
    const response = fakeResponse(200);
    expect(() =>
      item.telemetry.middleware?.(
        fakeRequest({ route: { path: '/health' } }) as never,
        response as never,
        next,
      ),
    ).not.toThrow();
    expect(next).toHaveBeenCalledOnce();

    vi.restoreAllMocks();
    vi.spyOn(context, 'with').mockImplementationOnce(() => {
      throw new Error('context entry boom');
    });
    const next2 = vi.fn();
    expect(() =>
      item.telemetry.middleware?.(
        fakeRequest({ route: { path: '/health' } }) as never,
        fakeResponse(200) as never,
        next2,
      ),
    ).not.toThrow();
    expect(next2).toHaveBeenCalledOnce();

    vi.restoreAllMocks();
    const response2 = fakeResponse(200);
    item.telemetry.middleware?.(
      fakeRequest({ route: { path: '/health' } }) as never,
      response2 as never,
      () => {},
    );
    vi.spyOn(process.hrtime, 'bigint').mockImplementationOnce(() => {
      throw new Error('finalize boom');
    });
    expect(() => response2.finish()).not.toThrow();
    expect(item.scheduled.length).toBeGreaterThanOrEqual(1);
  });

  it('exercises real DemoRequestScopedExceptionFilter with in-memory exporters and preserves headers and body', async () => {
    const item = harness();
    setActiveTelemetryRuntime(item.telemetry);
    const { DemoRequestScopedExceptionFilter } = await import(
      '../demo-requests/demo-requests.global-filter.js'
    );
    const filter = new DemoRequestScopedExceptionFilter({
      httpAdapter: {
        reply: vi.fn(),
        isHeadersSent: () => false,
        end: () => undefined,
      },
    } as never);
    const request = fakeRequest({
      method: 'POST',
      path: '/demo-requests',
      route: { path: '/demo-requests' },
    });
    const response = fakeResponse(503);
    const filterResponse = {
      setHeader: vi.fn(),
      status: vi.fn().mockReturnThis(),
      json: vi.fn(),
    };
    const host = {
      switchToHttp: () => ({
        getRequest: () => request,
        getResponse: () => filterResponse,
      }),
    };

    item.telemetry.middleware?.(request as never, response as never, () => {
      const pgError = Object.assign(new Error('canary demo sql error'), { code: '40P01' });
      filter.catch(pgError, host as never);
      response.finish();
    });

    await item.telemetry.flush();
    expect(filterResponse.setHeader).toHaveBeenCalledWith('Cache-Control', 'no-store');
    expect(filterResponse.status).toHaveBeenCalledWith(503);
    expect(filterResponse.json).toHaveBeenCalledWith(
      expect.objectContaining({ code: 'SERVICE_UNAVAILABLE' }),
    );
    const logs = item.logs.getFinishedLogRecords();
    expect(logs).toHaveLength(2);
    expect(logs[1]).toMatchObject({ severityText: 'INFO' });
    expect(logs[0]).toMatchObject({ severityText: 'ERROR', severityNumber: 17 });
    const rawBody = typeof logs[0]?.body === 'string' ? logs[0].body : '';
    expect(JSON.parse(rawBody)).toMatchObject({
      event: 'http.server.error',
      error_category: 'demo_request_unexpected',
      error_code: 'SERVICE_UNAVAILABLE',
      error_name: 'PostgresError',
      pg_code: '40P01',
    });
    expect(rawBody).not.toContain('canary demo sql error');
  });

  it('exports sanitized failure correlation and strips malformed correlation values', async () => {
    const item = harness();
    item.telemetry.reportUnexpectedError({
      route: 'unmatched',
      method: 'OTHER',
      status: 500,
      errorCategory: 'admin_provisioning_failure_persistence_failed',
      failureCode: 'PROVISIONING_INTERNAL_ERROR',
      operationId: '11111111-2222-4333-8444-555555555555',
      fence: 3,
      errorName: 'PostgresError',
      pgCode: '42501',
    });
    item.telemetry.reportUnexpectedError({
      route: 'unmatched',
      method: 'OTHER',
      status: 500,
      errorCategory: 'admin_provisioning_failure_persistence_failed',
      failureCode: 'canary@example.ma secret',
      operationId: 'canary@example.ma',
      fence: -1,
      errorName: 'PostgresError',
    });

    await item.telemetry.flush();
    const logs = item.logs.getFinishedLogRecords();
    expect(logs).toHaveLength(2);
    const firstBody = typeof logs[0]?.body === 'string' ? logs[0].body : '';
    const secondBody = typeof logs[1]?.body === 'string' ? logs[1].body : '';
    expect(JSON.parse(firstBody)).toMatchObject({
      event: 'http.server.error',
      error_category: 'admin_provisioning_failure_persistence_failed',
      failure_code: 'PROVISIONING_INTERNAL_ERROR',
      operation_id: '11111111-2222-4333-8444-555555555555',
      fence: 3,
      error_name: 'PostgresError',
      pg_code: '42501',
    });
    const second = JSON.parse(secondBody) as Record<string, unknown>;
    expect(second).not.toHaveProperty('failure_code');
    expect(second).not.toHaveProperty('operation_id');
    expect(second).not.toHaveProperty('fence');
    expect(secondBody).not.toContain('canary');
  });
});
