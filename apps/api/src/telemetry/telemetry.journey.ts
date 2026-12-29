import { ExportResultCode } from '@opentelemetry/core';
import { createTelemetry, type TelemetryExporters } from './telemetry.js';

export function createJourneyTelemetry(traceSigningKey: string) {
  const shutdown = () => Promise.resolve();
  const exporters: Required<TelemetryExporters> = {
    metric: {
      export: (_, done) => done({ code: ExportResultCode.SUCCESS }),
      forceFlush: shutdown,
      shutdown,
    },
    trace: {
      export(spans, done) {
        for (const span of spans) {
          const operation = span.attributes['db.operation.name'];
          if (typeof operation !== 'string' && typeof span.attributes['http.route'] !== 'string') continue;
          process.stdout.write(JSON.stringify({
            event: operation ? 'gymtrack.journey.database' : 'gymtrack.journey.http',
            traceId: span.spanContext().traceId,
            parentId: span.parentSpanContext?.spanId,
            spanId: span.spanContext().spanId,
            operation,
            timestamp: span.startTime[0] * 1000 + span.startTime[1] / 1e6,
            durationMs: span.duration[0] * 1000 + span.duration[1] / 1e6,
            statements: span.attributes['gymtrack.db.statements'],
            acquireMs: span.attributes['gymtrack.db.acquire_ms'],
            finishMs: span.attributes['gymtrack.db.finish_ms'],
            outcome: span.attributes['gymtrack.db.outcome'],
          }) + '\n');
        }
        done({ code: ExportResultCode.SUCCESS });
      },
      shutdown,
    },
    log: {
      forceFlush: shutdown,
      export(records, done) {
        for (const record of records) {
          if (typeof record.body !== 'string') continue;
          const fields: unknown = JSON.parse(record.body);
          if (!fields || typeof fields !== 'object' || !('event' in fields)) continue;
          if (fields.event !== 'http.server.request.completed' &&
              fields.event !== 'http.server.request.db_transaction.settled_after_close') continue;
          process.stdout.write(JSON.stringify({
            ...fields, spanId: record.spanContext?.spanId,
            timestamp: record.hrTime[0] * 1000 + record.hrTime[1] / 1e6,
          }) + '\n');
        }
        done({ code: ExportResultCode.SUCCESS });
      },
      shutdown,
    },
  };
  return createTelemetry({
    enabled: true, traceSigningKey, traceSampleRatio: 1, healthTraceSampleRatio: 1,
    environment: 'development', release: 'isolated-journey',
    endpoint: 'http://127.0.0.1', headers: {},
  }, { exporters, backgroundFlushIntervalMillis: 0 });
}
