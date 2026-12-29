import { randomUUID } from 'node:crypto';

import {
  context,
  createContextKey,
  SeverityNumber,
  SpanKind,
  SpanStatusCode,
  TraceFlags,
  trace,
  type Attributes,
  type Context,
  type Link,
} from '@opentelemetry/api';
import { AsyncLocalStorageContextManager } from '@opentelemetry/context-async-hooks';
import { OTLPLogExporter } from '@opentelemetry/exporter-logs-otlp-proto';
import { OTLPMetricExporter } from '@opentelemetry/exporter-metrics-otlp-proto';
import { OTLPTraceExporter } from '@opentelemetry/exporter-trace-otlp-proto';
import { resourceFromAttributes } from '@opentelemetry/resources';
import {
  BatchLogRecordProcessor,
  LoggerProvider,
  type LogRecordExporter,
} from '@opentelemetry/sdk-logs';
import {
  AggregationType,
  MeterProvider,
  PeriodicExportingMetricReader,
  type PushMetricExporter,
} from '@opentelemetry/sdk-metrics';
import {
  BatchSpanProcessor,
  ParentBasedSampler,
  TraceIdRatioBasedSampler,
  TracerProvider,
  type Sampler,
  type SamplingResult,
  type SpanExporter,
} from '@opentelemetry/sdk-trace';
import { waitUntil as vercelWaitUntil } from '@vercel/functions';
import type { RequestHandler } from 'express';

import {
  otlpSignalUrl,
  type TelemetrySettings,
} from './telemetry.config.js';
import { isTransactionOperation, RequestDatabaseWork } from './telemetry.database.js';
import {
  createInstanceStart,
  httpMethodFor,
  isAuthProbeCompletion,
  trustedWebTrace,
  authenticationFailures,
  requestKindFor,
  routeTemplateFor,
  statusClassFor,
} from './telemetry.request.js';
import {
  getActiveTelemetryRuntime,
  isRequestErrorReported,
  markRequestErrorReported,
  setActiveTelemetryRuntime,
  skipDatabaseTiming,
  type DatabaseTimingRecorder,
  type DatabaseOperationName,
  type InternalOperationName,
  type RequestMetricName,
  type TelemetryRuntime,
  type UnexpectedErrorInput,
} from './telemetry.runtime.js';

const telemetryServiceName = 'gymtrack-api';
export const durationHistogramBoundaries = [
  0.025, 0.05, 0.1, 0.15, 0.25, 0.35, 0.5, 0.75, 1, 1.5, 2, 2.5, 5, 10,
];

const defaultBackgroundFlushIntervalMillis = 15_000;

const meterName = 'gymtrack-api';
const exportTimeoutMillis = 5000;
const metricExportIntervalMillis = 60_000;
const batchScheduledDelayMillis = 2000;
const batchMaxQueueSize = 256;
const batchMaxExportBatchSize = 64;

const durationInstrument = 'http.server.request.duration';
const countInstrument = 'gymtrack.http.server.request.count';
const errorEvent = 'http.server.error';
const slowRequestSeconds = 1;
const failureCodePattern = /^[A-Z][A-Z0-9_]{0,63}$/;
const operationIdPattern =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const dbDurationInstrument = 'gymtrack.db.transaction.duration';
const dbCountInstrument = 'gymtrack.db.transaction.count';

type RequestOutcome = 'success' | 'denied' | 'timeout' | 'aborted' | 'error';

class RequestKindSampler implements Sampler {
  private readonly application: TraceIdRatioBasedSampler;
  private readonly health: TraceIdRatioBasedSampler;

  constructor(applicationRatio: number, healthRatio: number) {
    this.application = new TraceIdRatioBasedSampler(applicationRatio);
    this.health = new TraceIdRatioBasedSampler(healthRatio);
  }

  shouldSample(
    _context: Context,
    traceId: string,
    _spanName: string,
    _spanKind: SpanKind,
    attributes: Attributes,
    _links: Link[],
  ): SamplingResult {
    const sampler = attributes['gymtrack.request.kind'] === 'health'
      ? this.health
      : this.application;
    return sampler.shouldSample(_context, traceId);
  }

  toString(): string {
    return 'RequestKindSampler';
  }
}

function isTraceSampled(traceFlags: number): boolean {
  return (traceFlags & TraceFlags.SAMPLED) === TraceFlags.SAMPLED;
}

function requestOutcome(status: number | undefined, statusClass: string, databaseTimedOut: boolean): RequestOutcome {
  if (statusClass === 'aborted') return 'aborted';
  if (status === 408 || status === 504 || (statusClass === '5xx' && databaseTimedOut)) return 'timeout';
  if (statusClass === '4xx') return 'denied';
  if (statusClass === '2xx' || statusClass === '3xx') return 'success';
  return 'error';
}

type RequestCompletion = {
  route: string;
  method: string;
  status_class: string;
  outcome: RequestOutcome;
  probe?: 'auth-api';
  caller?: string;
  trace_id?: string;
};

const requestDatabaseWorkKey = createContextKey('gymtrack.request.database-work');
const transactionStatementsKey = createContextKey('gymtrack.db.transaction-statements');

class StatementCounter {
  count = 0;
}

function statementCounter(value: unknown): StatementCounter | undefined {
  return value instanceof StatementCounter ? value : undefined;
}

function activeRequestDatabaseWork(): RequestDatabaseWork | undefined {
  const work = context.active().getValue(requestDatabaseWorkKey);
  return work instanceof RequestDatabaseWork ? work : undefined;
}

export type TelemetryExporters = {
  trace?: SpanExporter;
  metric?: PushMetricExporter;
  log?: LogRecordExporter;
};

export type TelemetryOptions = {
  exporters?: TelemetryExporters;
  waitUntil?: (promise: Promise<unknown>) => void;
  backgroundFlushIntervalMillis?: number;
  uptimeMillis?: () => number;
};

export type Telemetry = TelemetryRuntime & {
  readonly enabled: boolean;
  readonly middleware: RequestHandler | undefined;
  markInstanceReady?(): void;
  flush(): Promise<boolean>;
  shutdown(): Promise<void>;
};

type TelemetryResponseShape = {
  statusCode?: number;
  writableFinished?: boolean;
  once(event: 'finish' | 'close', listener: () => void): unknown;
};

type ActiveTelemetry = Required<Omit<Telemetry, 'enabled' | 'middleware'>> & {
  middleware: RequestHandler;
};

export function createTelemetry(
  settings: Extract<TelemetrySettings, { enabled: true }>,
  options: TelemetryOptions = {},
): Telemetry {
  const active = buildTelemetry(settings, options);
  return {
    enabled: true,
    middleware: active.middleware,
    reportUnexpectedError: active.reportUnexpectedError,
    reportMailFailure: active.reportMailFailure,
    traceDatabaseOperation: active.traceDatabaseOperation,
    traceInternalOperation: active.traceInternalOperation,
    recordRequestMetric: active.recordRequestMetric,
    countDatabaseStatement: active.countDatabaseStatement,
    markDatabaseTimeout: active.markDatabaseTimeout,
    markInstanceReady: active.markInstanceReady,
    flush: active.flush,
    shutdown: active.shutdown,
  };
}

function buildTelemetry(
  settings: Extract<TelemetrySettings, { enabled: true }>,
  options: TelemetryOptions,
): ActiveTelemetry {
  const baseResourceAttributes = {
    'service.name': telemetryServiceName,
    'deployment.environment.name': settings.environment,
  };
  const metricResource = resourceFromAttributes({
    ...baseResourceAttributes,
    'service.instance.id': randomUUID(),
  });
  const signalResource = resourceFromAttributes({
    ...baseResourceAttributes,
    'service.version': settings.release,
  });

  const traceExporter =
    options.exporters?.trace ??
    new OTLPTraceExporter({
      url: otlpSignalUrl(settings.endpoint, 'traces'),
      headers: settings.headers,
      timeoutMillis: exportTimeoutMillis,
    });
  const metricExporter =
    options.exporters?.metric ??
    new OTLPMetricExporter({
      url: otlpSignalUrl(settings.endpoint, 'metrics'),
      headers: settings.headers,
      timeoutMillis: exportTimeoutMillis,
    });
  const logExporter =
    options.exporters?.log ??
    new OTLPLogExporter({
      url: otlpSignalUrl(settings.endpoint, 'logs'),
      headers: settings.headers,
      timeoutMillis: exportTimeoutMillis,
    });

  const requestKindSampler = new RequestKindSampler(
    settings.traceSampleRatio,
    settings.healthTraceSampleRatio,
  );
  const tracerProvider = new TracerProvider({
    resource: signalResource,
    sampler: new ParentBasedSampler({
      root: requestKindSampler,
      remoteParentSampled: requestKindSampler,
      remoteParentNotSampled: requestKindSampler,
    }),
    spanProcessors: [
      new BatchSpanProcessor({
        exporter: traceExporter,
        maxQueueSize: batchMaxQueueSize,
        maxExportBatchSize: batchMaxExportBatchSize,
        scheduledDelayMillis: batchScheduledDelayMillis,
        exportTimeoutMillis,
      }),
    ],
  });

  const meterProvider = new MeterProvider({
    resource: metricResource,
    views: [
      {
        instrumentName: durationInstrument,
        aggregation: {
          type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
          options: { boundaries: durationHistogramBoundaries },
        },
      },
      {
        instrumentName: dbDurationInstrument,
        aggregation: {
          type: AggregationType.EXPLICIT_BUCKET_HISTOGRAM,
          options: { boundaries: durationHistogramBoundaries },
        },
      },
    ],
    readers: [
      new PeriodicExportingMetricReader({
        exporter: metricExporter,
        exportIntervalMillis: metricExportIntervalMillis,
        exportTimeoutMillis,
      }),
    ],
  });

  const loggerProvider = new LoggerProvider({
    resource: signalResource,
    processors: [
      new BatchLogRecordProcessor({
        exporter: logExporter,
        maxQueueSize: batchMaxQueueSize,
        maxExportBatchSize: batchMaxExportBatchSize,
        scheduledDelayMillis: batchScheduledDelayMillis,
        exportTimeoutMillis,
      }),
    ],
  });

  try {
    context.setGlobalContextManager(new AsyncLocalStorageContextManager().enable());
    trace.setGlobalTracerProvider(tracerProvider);
  } catch {}
  const tracer = tracerProvider.getTracer(meterName);
  const meter = meterProvider.getMeter(meterName);
  const duration = meter.createHistogram(durationInstrument, {
    unit: 's',
    description: 'Completed HTTP server request duration',
  });
  const authFailures = meter.createCounter('gymtrack.auth.failure.count');
  const count = meter.createCounter(countInstrument, {
    unit: '{request}',
    description: 'Completed HTTP server requests',
  });
  const dbDuration = meter.createHistogram(dbDurationInstrument, {
    unit: 's',
    description: 'Database transaction duration',
  });
  const dbCount = meter.createCounter(dbCountInstrument, {
    unit: '{transaction}',
    description: 'Database transactions',
  });
  const logger = loggerProvider.getLogger(meterName);

  const instanceStart = createInstanceStart(options.uptimeMillis);

  let flushFailureReported = false;
  let lastBackgroundFlushAt: number | undefined;
  const flushQueue: Array<{ resolve: (value: boolean) => void }> = [];
  let flushWorkerRunning = false;

  const runFlushWorker = async (): Promise<void> => {
    if (flushWorkerRunning) return;
    flushWorkerRunning = true;
    try {
      while (flushQueue.length > 0) {
        const jobs = flushQueue.splice(0, flushQueue.length);
        const result = await flushTelemetryProviders(
          [tracerProvider, meterProvider, loggerProvider],
          exportTimeoutMillis,
        );
        const ok = result.ok;
        if (!ok && !flushFailureReported) {
          flushFailureReported = true;
          console.warn(`[telemetry] export failed: ${result.failure}`);
        }
        for (const job of jobs) job.resolve(ok);
      }
    } finally {
      flushWorkerRunning = false;
      if (flushQueue.length > 0) void runFlushWorker();
    }
  };

  const flush = (): Promise<boolean> => {
    return new Promise<boolean>((resolve) => {
      flushQueue.push({ resolve });
      void runFlushWorker();
    });
  };

  const shutdown = async (): Promise<void> => {
    await Promise.allSettled([
      tracerProvider.shutdown(),
      meterProvider.shutdown(),
      loggerProvider.shutdown(),
    ]);
    const activeRuntime = getActiveTelemetryRuntime();
    if (activeRuntime?.traceDatabaseOperation === traceDatabaseOperation) {
      setActiveTelemetryRuntime(undefined);
    }
  };

  const scheduleFlush = (immediate = false): void => {
    const now = Date.now();
    const interval = options.backgroundFlushIntervalMillis ?? defaultBackgroundFlushIntervalMillis;
    if (
      !immediate &&
      lastBackgroundFlushAt !== undefined &&
      now - lastBackgroundFlushAt < interval
    ) {
      return;
    }
    lastBackgroundFlushAt = now;
    const pending = flush();
    try {
      (options.waitUntil ?? vercelWaitUntil)(pending);
    } catch {
      void pending;
    }
  };

  const reportUnexpectedError = (input: UnexpectedErrorInput): void => {
    const traceId = trace.getActiveSpan()?.spanContext().traceId;
    const payload: Record<string, unknown> = {
      event: errorEvent,
      service: telemetryServiceName,
      environment: settings.environment,
      release: settings.release,
      route: input.route,
      method: input.method,
      status: input.status,
      status_class: statusClassFor(input.status),
      error_category: input.errorCategory,
    };
    if (typeof input.errorCode === 'string' && input.errorCode.length > 0) {
      payload.error_code = input.errorCode;
    }
    if (typeof input.errorName === 'string' && input.errorName.length > 0) {
      payload.error_name = input.errorName;
    }
    if (typeof input.pgCode === 'string' && input.pgCode.length > 0) {
      payload.pg_code = input.pgCode;
    }
    if (
      typeof input.failureCode === 'string' &&
      failureCodePattern.test(input.failureCode)
    ) {
      payload.failure_code = input.failureCode;
    }
    if (
      typeof input.operationId === 'string' &&
      operationIdPattern.test(input.operationId)
    ) {
      payload.operation_id = input.operationId;
    }
    if (
      typeof input.fence === 'number' &&
      Number.isSafeInteger(input.fence) &&
      input.fence >= 0
    ) {
      payload.fence = input.fence;
    }
    if (traceId) payload.trace_id = traceId;
    logger.emit({
      severityNumber: SeverityNumber.ERROR,
      severityText: 'ERROR',
      body: JSON.stringify(payload),
    });
  };

  const reportMailFailure = (outcome: 'rejected' | 'unknown' | 'unavailable'): void => {
    try {
      logger.emit({
        severityNumber: SeverityNumber.WARN,
        severityText: 'WARN',
        body: JSON.stringify({ event: 'mail.delivery.failed', release: settings.release, outcome }),
      });
      scheduleFlush(true);
    } catch {}
  };

  const traceDatabaseWork = async <T>(
    operation: DatabaseOperationName,
    work: (recordTiming: DatabaseTimingRecorder) => Promise<T>,
  ): Promise<T> => {
    const isTransaction = isTransactionOperation(operation);
    let dbSpan: ReturnType<typeof tracer.startSpan> | undefined;
    let spanContext: ReturnType<typeof trace.setSpan> | undefined;
    let startedAt = 0n;
    try {
      dbSpan = tracer.startSpan(
        `db.${isTransaction ? 'transaction' : 'operation'}.${operation}`,
        {
          kind: SpanKind.CLIENT,
          attributes: {
            'db.system': 'postgresql',
            'db.operation.name': operation,
          },
        },
        context.active(),
      );
      spanContext = trace.setSpan(context.active(), dbSpan);
      if (isTransaction) spanContext = spanContext.setValue(transactionStatementsKey, new StatementCounter());
      startedAt = process.hrtime.bigint();
    } catch {
      try {
        dbSpan?.end();
      } catch {}
      return work(skipDatabaseTiming);
    }

    const transactionSpan = dbSpan;
    const requestWork = activeRequestDatabaseWork();
    const recordTiming: DatabaseTimingRecorder = isTransaction
      ? (phase, elapsedMs) => {
          try {
            transactionSpan.setAttribute(`gymtrack.db.${phase}_ms`, elapsedMs);
            if (phase === 'admission') requestWork?.add('db_admission_ms', elapsedMs);
            if (phase === 'acquire') requestWork?.add('db_acquire_ms', elapsedMs);
          } catch {
            return;
          }
        }
      : skipDatabaseTiming;
    let result!: T;
    let failed = false;
    let workError: unknown;
    let invoked = false;
    try {
      result = await context.with(spanContext, () => {
        invoked = true;
        return work(recordTiming);
      });
    } catch (error) {
      if (!invoked) {
        try {
          dbSpan.end();
        } catch {}
        return work(skipDatabaseTiming);
      }
      failed = true;
      workError = error;
    }

    try {
      const durationSeconds =
        Number(process.hrtime.bigint() - startedAt) / 1_000_000_000;
      const outcome = failed ? 'error' : 'ok';
      dbSpan.setAttribute('gymtrack.db.outcome', outcome);
      if (failed) {
        dbSpan.setStatus({ code: SpanStatusCode.ERROR });
      }
      dbSpan.setAttribute('gymtrack.db.duration_ms', durationSeconds * 1000);
      const statements = statementCounter(spanContext.getValue(transactionStatementsKey));
      if (isTransaction && statements) dbSpan.setAttribute('gymtrack.db.statements', statements.count);
      if (isTransaction) {
        dbDuration.record(durationSeconds, {
          'db.operation.name': operation,
          'gymtrack.db.outcome': outcome,
        });
        dbCount.add(1, {
          'db.operation.name': operation,
          'gymtrack.db.outcome': outcome,
        });
      }
    } catch {} finally {
      try {
        dbSpan.end();
      } catch {}
    }

    if (failed) throw workError;
    return result;
  };

  const traceDatabaseOperation = async <T>(
    operation: DatabaseOperationName,
    work: (recordTiming: DatabaseTimingRecorder) => Promise<T>,
  ): Promise<T> => {
    const databaseWork = context.active().getValue(requestDatabaseWorkKey);
    if (!isTransactionOperation(operation) || !(databaseWork instanceof RequestDatabaseWork)) {
      return traceDatabaseWork(operation, work);
    }

    return databaseWork.track(operation, () => traceDatabaseWork(operation, work));
  };

  const traceInternalOperation = async <T>(
    operation: InternalOperationName,
    work: () => Promise<T>,
  ): Promise<T> => {
    let opSpan: ReturnType<typeof tracer.startSpan> | undefined;
    let spanContext: ReturnType<typeof trace.setSpan> | undefined;
    let startedAt = 0n;
    try {
      opSpan = tracer.startSpan(
        `app.operation.${operation}`,
        { kind: SpanKind.INTERNAL, attributes: { 'gymtrack.operation.name': operation } },
        context.active(),
      );
      spanContext = trace.setSpan(context.active(), opSpan);
      startedAt = process.hrtime.bigint();
    } catch {
      try {
        opSpan?.end();
      } catch {}
      return work();
    }
    const span = opSpan;
    let failed = false;
    let workError: unknown;
    let result!: T;
    try {
      result = await context.with(spanContext, work);
    } catch (error) {
      failed = true;
      workError = error;
    }
    try {
      span.setAttribute('gymtrack.operation.duration_ms', Number(process.hrtime.bigint() - startedAt) / 1_000_000);
      span.setAttribute('gymtrack.operation.outcome', failed ? 'error' : 'ok');
      if (failed) span.setStatus({ code: SpanStatusCode.ERROR });
    } catch {} finally {
      try {
        span.end();
      } catch {}
    }
    if (failed) throw workError;
    return result;
  };

  const recordRequestMetric = (name: RequestMetricName, value: number): void => {
    activeRequestDatabaseWork()?.add(name, value);
  };

  const countDatabaseStatement = (): void => {
    const statements = statementCounter(context.active().getValue(transactionStatementsKey));
    if (statements) statements.count += 1;
    activeRequestDatabaseWork()?.add('db_statements', 1);
  };

  const middleware: RequestHandler = (request, response, next) => {
    const shape: TelemetryResponseShape = response;
    let spanContext: ReturnType<typeof trace.setSpan> | undefined;
    let setupSucceeded = false;

    try {
      const startedAt = process.hrtime.bigint();
      const instance = instanceStart.observeRequest();
      const method = httpMethodFor(request.method);
      const requestKind = requestKindFor(request.path);
      const { caller, remoteParent } = trustedWebTrace(request.headers, settings.traceSigningKey) ?? {};
      const parentContext = remoteParent
        ? trace.setSpanContext(context.active(), remoteParent)
        : undefined;
      const span = tracer.startSpan(
        'http.server.request',
        {
          kind: SpanKind.SERVER,
          ...(parentContext ? {} : { root: true }),
          attributes: {
            'http.request.method': method,
            'gymtrack.request.kind': requestKind,
            ...(caller ? { 'gymtrack.caller': caller } : {}),
          },
        },
        parentContext,
      );
      let finalized = false;
      let completion: { at: bigint; attempts: number; fields: RequestCompletion } | undefined;
      const databaseWork = new RequestDatabaseWork((operation, attempt) => {
        if (!completion) return;
        try {
          logger.emit({
            severityNumber: SeverityNumber.INFO,
            severityText: 'INFO',
            body: JSON.stringify({
              event: 'http.server.request.db_transaction.settled_after_close',
              release: settings.release,
              ...completion.fields,
              ...databaseWork.snapshot(),
              db_timed_out: databaseWork.timedOut,
              db_operation: operation,
              db_started_after_close: attempt > completion.attempts,
              db_post_close_settlement_ms: Number(process.hrtime.bigint() - completion.at) / 1_000_000,
            }),
          });
          scheduleFlush(true);
        } catch {}
      });

      const finalize = (aborted: boolean): void => {
        if (finalized) return;
        finalized = true;
        try {
          const route = routeTemplateFor(request);
          const status = aborted ? undefined : shape.statusCode;
          const statusClass = aborted ? 'aborted' : statusClassFor(status);
          const closedAt = process.hrtime.bigint();
          const durationSeconds = Number(closedAt - startedAt) / 1_000_000_000;
          const category = authenticationFailures.get(request);
          const auth = category && (status === 401 || status === 403 || status === 503)
            ? { auth_failure: category, status }
            : undefined;
          const probe = isAuthProbeCompletion({
            method,
            route,
            status,
            authFailure: category,
            headers: request.headers,
            secret: settings.authProbeSecret,
          }) ? 'auth-api' : undefined;
          const snapshot = databaseWork.snapshot();
          const { traceId, traceFlags } = span.spanContext();
          const fields: RequestCompletion = {
            route,
            method,
            status_class: statusClass,
            outcome: requestOutcome(status, statusClass, databaseWork.timedOut),
            ...(probe ? { probe } : {}),
            ...(caller ? { caller } : {}),
            ...(isTraceSampled(traceFlags) ? { trace_id: traceId } : {}),
          };
          completion = { at: closedAt, attempts: snapshot.db_transactions, fields };
          const metricAttributes: Attributes = {
            'http.request.method': method,
            'http.route': route,
            'http.response.status_class': statusClass,
          };

          span.updateName(route);
          span.setAttributes({
            'http.route': route,
            'http.response.status_class': statusClass,
            ...(status === undefined ? {} : { 'http.response.status_code': status }),
          });
          if (aborted || statusClass === '5xx') {
            span.setStatus({
              code: SpanStatusCode.ERROR,
              ...(aborted ? { message: 'aborted' } : {}),
            });
          }
          span.end();

          duration.record(durationSeconds, metricAttributes);
          count.add(1, metricAttributes);

          if (!aborted && (status ?? 0) >= 500 && !isRequestErrorReported(request)) {
            logger.emit({
              severityNumber: SeverityNumber.ERROR,
              severityText: 'ERROR',
              body: JSON.stringify({
                event: errorEvent,
                service: telemetryServiceName,
                environment: settings.environment,
                release: settings.release,
                route,
                method,
                status: status ?? 0,
                status_class: statusClass,
                error_category: 'unexpected_5xx',
                error_name: 'UnexpectedServerError',
                trace_id: span.spanContext().traceId,
              }),
            });
            markRequestErrorReported(request);
          }

          const warning = durationSeconds >= slowRequestSeconds || fields.outcome === 'timeout' ||
            auth?.status === 401 || (auth?.status === 503 && category !== 'read_cancelled');
          logger.emit({
            severityNumber: warning ? SeverityNumber.WARN : SeverityNumber.INFO,
            severityText: warning ? 'WARN' : 'INFO',
            body: JSON.stringify({
              event: 'http.server.request.completed',
              release: settings.release,
              ...fields,
              ...auth,
              duration_seconds: durationSeconds,
              ...instance,
              ...snapshot,
            }),
          });
          if (auth) authFailures.add(1, { ...metricAttributes, ...auth });
        } catch {} finally {
          try {
            scheduleFlush(aborted || (shape.statusCode ?? 0) >= 500);
          } catch {}
        }
      };

      shape.once('finish', () => finalize(false));
      shape.once('close', () => finalize(!shape.writableFinished));
      spanContext = trace.setSpan(
        context.active().setValue(requestDatabaseWorkKey, databaseWork),
        span,
      );
      setupSucceeded = true;
    } catch {
      setupSucceeded = false;
    }

    if (setupSucceeded && spanContext) {
      let invoked = false;
      try {
        context.with(spanContext, () => {
          invoked = true;
          next();
        });
        return;
      } catch (error) {
        if (invoked) throw error;
      }
    }
    next();
  };

  const telemetryInstance: ActiveTelemetry = {
    middleware,
    reportUnexpectedError,
    reportMailFailure,
    traceDatabaseOperation,
    traceInternalOperation,
    recordRequestMetric,
    countDatabaseStatement,
    markDatabaseTimeout() {
      const request = activeRequestDatabaseWork();
      if (request) request.timedOut = true;
    },
    markInstanceReady: instanceStart.markReady,
    flush,
    shutdown,
  };
  return telemetryInstance;
}

export async function flushTelemetryProviders(
  providers: Array<{
    forceFlush(options?: { timeoutMillis?: number }): Promise<void>;
  }>,
  timeoutMillis: number,
): Promise<{ ok: true } | { ok: false; failure: 'timeout' | 'rejected' }> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const flushed = Promise.allSettled(
      providers.map((provider) => provider.forceFlush({ timeoutMillis })),
    );
    const timeout = new Promise<'timeout'>((resolve) => {
      timer = setTimeout(() => resolve('timeout'), timeoutMillis);
    });
    const outcome = await Promise.race([flushed, timeout]);
    if (outcome === 'timeout') return { ok: false, failure: 'timeout' };
    return outcome.every((result) => result.status === 'fulfilled')
      ? { ok: true }
      : { ok: false, failure: 'rejected' };
  } catch {
    return { ok: false, failure: 'rejected' };
  } finally {
    if (timer) clearTimeout(timer);
  }
}
