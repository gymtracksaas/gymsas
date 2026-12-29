import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { context, trace } from '@opentelemetry/api';

import {
  setActiveTelemetryRuntime,
  skipDatabaseTiming,
  type DatabaseOperationName,
  type TelemetryRuntime,
} from './telemetry.runtime.js';
import { runObservedDatabaseTransaction, runTimedDatabaseTransaction } from './telemetry.database.js';
import { createTelemetry } from './telemetry.js';

function runtimeStub(
  traceDatabaseOperation: TelemetryRuntime['traceDatabaseOperation'],
): TelemetryRuntime {
  return {
    reportUnexpectedError: vi.fn(),
    traceDatabaseOperation,
  };
}

function transactionTelemetry() {
  const spans = new InMemorySpanExporter();
  const telemetry = createTelemetry(
    {
      enabled: true,
      endpoint: 'https://otlp.grafana.net/otlp',
      headers: { Authorization: 'Basic test' },
      traceSampleRatio: 1,
      healthTraceSampleRatio: 1,
      environment: 'development',
      release: 'test-sha',
    },
    {
      exporters: {
        trace: spans,
        metric: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
        log: new InMemoryLogRecordExporter(),
      },
      waitUntil: () => {},
    },
  );
  setActiveTelemetryRuntime(telemetry);
  return { telemetry, spans };
}

describe('runObservedDatabaseTransaction', () => {
  afterEach(() => {
    setActiveTelemetryRuntime(undefined);
    vi.restoreAllMocks();
  });

  it('passes through when telemetry is disabled', async () => {
    setActiveTelemetryRuntime(undefined);
    const work = vi.fn(async () => 'ok');
    const result = await runObservedDatabaseTransaction('identity_read', work);
    expect(result).toBe('ok');
    expect(work).toHaveBeenCalledOnce();
  });

  it.each<DatabaseOperationName>([
    'identity_read',
    'identity_write',
    'anonymous_write',
  ])('delegates %s to runtime.traceDatabaseOperation when enabled', async (operation) => {
    const spy = vi.fn();
    setActiveTelemetryRuntime(
      runtimeStub(async (op, work) => {
        spy(op, work);
        return work(skipDatabaseTiming);
      }),
    );
    const work = vi.fn(async () => 42);
    const result = await runObservedDatabaseTransaction(operation, work);
    expect(result).toBe(42);
    expect(spy).toHaveBeenCalledWith(operation, work);
  });

  it.each(['commit', 'rollback'])('records acquire and finish time on %s', async (outcome) => {
    const failure = new Error('transaction failed');
    const { telemetry, spans } = transactionTelemetry();
    try {
      const result = runTimedDatabaseTransaction(
        'identity_read',
        (work) => work(undefined),
        async () => {
          if (outcome === 'rollback') throw failure;
          return 'committed';
        },
      );
      if (outcome === 'rollback') await expect(result).rejects.toBe(failure);
      else await expect(result).resolves.toBe('committed');
      await telemetry.flush();
      const span = spans.getFinishedSpans().find(({ name }) => name === 'db.transaction.identity_read');
      expect(span?.attributes).toMatchObject({
        'gymtrack.db.acquire_ms': expect.any(Number),
        'gymtrack.db.finish_ms': expect.any(Number),
        'gymtrack.db.outcome': outcome === 'commit' ? 'ok' : 'error',
      });
    } finally {
      await telemetry.shutdown();
    }
  });

  it.each(['span setup', 'context entry'])('preserves parent timing when %s fails', async (stage) => {
    const { telemetry } = transactionTelemetry();
    const parent = trace.getTracer('test').startSpan('http.server.request');
    const setParentAttribute = vi.spyOn(parent, 'setAttribute');
    try {
      await context.with(trace.setSpan(context.active(), parent), async () => {
        expect(trace.getActiveSpan()).toBe(parent);
        parent.setAttribute('gymtrack.db.acquire_ms', 42);
        if (stage === 'span setup') {
          vi.spyOn(trace, 'setSpan').mockImplementationOnce(() => { throw new Error('setup failed'); });
        } else {
          vi.spyOn(context, 'with').mockImplementationOnce(() => { throw new Error('context entry failed'); });
        }
        const work = vi.fn(async () => 'committed');
        await expect(runTimedDatabaseTransaction('identity_write', (callback) => callback(undefined), work))
          .resolves.toBe('committed');
        expect(work).toHaveBeenCalledOnce();
      });
      expect(setParentAttribute.mock.calls).toEqual([['gymtrack.db.acquire_ms', 42]]);
    } finally {
      parent.end();
      await telemetry.shutdown();
    }
  });

  it('preserves committed result and original rollback error if post-work recording fails', async () => {
    const { telemetry } = transactionTelemetry();

    let call = 0;
    const origHrtime = () => BigInt(Date.now()) * 1_000_000n;
    vi.spyOn(process.hrtime, 'bigint').mockImplementation(() => {
      call += 1;
      if (call === 2 || call === 4) {
        throw new Error('recording failure');
      }
      return origHrtime();
    });

    const commitWork = vi.fn(async () => 'row-saved');
    await expect(
      runObservedDatabaseTransaction('identity_write', commitWork),
    ).resolves.toBe('row-saved');
    expect(commitWork).toHaveBeenCalledOnce();

    const dbError = new Error('rollback error');
    const rollbackWork = vi.fn(async () => {
      throw dbError;
    });
    await expect(
      runObservedDatabaseTransaction('anonymous_write', rollbackWork),
    ).rejects.toBe(dbError);
    expect(rollbackWork).toHaveBeenCalledOnce();

    await telemetry.shutdown();
  });
});
