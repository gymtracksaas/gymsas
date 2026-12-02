import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  AggregationTemporality,
  InMemoryMetricExporter,
} from '@opentelemetry/sdk-metrics';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';
import { context, trace } from '@opentelemetry/api';

import {
  setActiveTelemetryRuntime,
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
        return work();
      }),
    );
    const work = vi.fn(async () => 42);
    const result = await runObservedDatabaseTransaction(operation, work);
    expect(result).toBe(42);
    expect(spy).toHaveBeenCalledWith(operation, work);
  });

  it.each(['commit', 'rollback'])('records acquire and finish time on %s', async (outcome) => {
    const failure = new Error('transaction failed');
    const setAttribute = vi.fn();
    vi.spyOn(trace, 'getActiveSpan').mockReturnValue({ setAttribute } as unknown as ReturnType<typeof trace.getActiveSpan>);
    vi.spyOn(performance, 'now')
      .mockReturnValueOnce(10)
      .mockReturnValueOnce(15)
      .mockReturnValueOnce(25)
      .mockReturnValueOnce(28);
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
    expect(setAttribute.mock.calls).toEqual([
      ['gymtrack.db.acquire_ms', 5],
      ['gymtrack.db.finish_ms', 3],
    ]);
  });

  it('executes work once when telemetry span setup throws', async () => {
    const spans = new InMemorySpanExporter();
    const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(
      {
        enabled: true,
        endpoint: 'https://otlp.grafana.net/otlp',
        headers: { Authorization: 'Basic test' },
        traceSampleRatio: 1,
        environment: 'development',
        release: 'test-sha',
      },
      { exporters: { trace: spans, metric: metrics, log: logs }, waitUntil: () => {} },
    );
    setActiveTelemetryRuntime(telemetry);
    vi.spyOn(trace, 'setSpan').mockImplementationOnce(() => {
      throw new Error('setup boom');
    });

    const work = vi.fn(async () => 'committed');
    await expect(runObservedDatabaseTransaction('identity_write', work)).resolves.toBe(
      'committed',
    );
    expect(work).toHaveBeenCalledOnce();

    vi.spyOn(context, 'with').mockImplementationOnce(() => {
      throw new Error('context entry boom');
    });
    const work2 = vi.fn(async () => 'committed-after-context-fail');
    await expect(runObservedDatabaseTransaction('identity_read', work2)).resolves.toBe(
      'committed-after-context-fail',
    );
    expect(work2).toHaveBeenCalledOnce();
    await telemetry.shutdown();
  });

  it('preserves committed result and original rollback error if post-work recording fails', async () => {
    const spans = new InMemorySpanExporter();
    const metrics = new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE);
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(
      {
        enabled: true,
        endpoint: 'https://otlp.grafana.net/otlp',
        headers: { Authorization: 'Basic test' },
        traceSampleRatio: 1,
        environment: 'development',
        release: 'test-sha',
      },
      { exporters: { trace: spans, metric: metrics, log: logs }, waitUntil: () => {} },
    );
    setActiveTelemetryRuntime(telemetry);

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
