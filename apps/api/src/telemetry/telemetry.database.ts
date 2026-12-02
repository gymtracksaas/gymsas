import {
  getActiveTelemetryRuntime,
  skipDatabaseTiming,
  type DatabaseTimingRecorder,
  type DatabaseOperationName,
  type TelemetryRuntime,
} from './telemetry.runtime.js';

export async function runObservedDatabaseTransaction<T>(
  operation: DatabaseOperationName,
  work: (recordTiming: DatabaseTimingRecorder) => Promise<T>,
): Promise<T> {
  let runtime: TelemetryRuntime | undefined;
  try {
    runtime = getActiveTelemetryRuntime();
  } catch {
    runtime = undefined;
  }
  if (!runtime) {
    return work(skipDatabaseTiming);
  }
  return runtime.traceDatabaseOperation(operation, work);
}

export async function runTimedDatabaseTransaction<T, Tx>(
  operation: 'identity_read' | 'identity_write' | 'anonymous_write',
  transaction: (callback: (tx: Tx) => Promise<T>) => Promise<T>,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return runObservedDatabaseTransaction(operation, async (recordTiming) => {
    const startedAt = performance.now();
    let callbackExitedAt: number | undefined;
    try {
      return await transaction(async (tx) => {
        recordTiming('acquire', performance.now() - startedAt);
        try {
          return await work(tx);
        } finally {
          callbackExitedAt = performance.now();
        }
      });
    } finally {
      if (callbackExitedAt !== undefined) {
        recordTiming('finish', performance.now() - callbackExitedAt);
      }
    }
  });
}
