import { describe, expect, it, vi } from 'vitest';

import { setActiveTelemetryRuntime } from './telemetry.runtime.js';
import { runObservedDatabaseTransaction } from './telemetry.database.js';

describe('runObservedDatabaseTransaction', () => {
  it('passes through when telemetry is disabled', async () => {
    setActiveTelemetryRuntime(undefined);
    const work = vi.fn(async () => 'ok');
    const result = await runObservedDatabaseTransaction('withIdentity', work);
    expect(result).toBe('ok');
    expect(work).toHaveBeenCalledOnce();
  });

  it('delegates to runtime.traceDatabaseOperation when enabled', async () => {
    const runtime = {
      traceDatabaseOperation: vi.fn(async (_op: string, work: () => Promise<unknown>) => work()),
    };
    setActiveTelemetryRuntime(runtime as never);
    const work = vi.fn(async () => 42);
    const result = await runObservedDatabaseTransaction('withIdentity', work);
    expect(result).toBe(42);
    expect(runtime.traceDatabaseOperation).toHaveBeenCalledWith('withIdentity', work);
    setActiveTelemetryRuntime(undefined);
  });

  it('rethrows errors intact', async () => {
    const err = new Error('db boom');
    const runtime = {
      traceDatabaseOperation: vi.fn(async (_op: string, work: () => Promise<unknown>) => work()),
    };
    setActiveTelemetryRuntime(runtime as never);
    const work = vi.fn(async () => {
      throw err;
    });
    await expect(runObservedDatabaseTransaction('withIdentity', work)).rejects.toBe(err);
    setActiveTelemetryRuntime(undefined);
  });
});