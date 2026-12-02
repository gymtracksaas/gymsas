import { trace } from '@opentelemetry/api';

import {
  getActiveTelemetryRuntime,
  type DatabaseOperationName,
  type TelemetryRuntime,
} from './telemetry.runtime.js';

export async function runObservedDatabaseTransaction<T>(
  operation: DatabaseOperationName,
  work: () => Promise<T>,
): Promise<T> {
  let runtime: TelemetryRuntime | undefined;
  try {
    runtime = getActiveTelemetryRuntime();
  } catch {
    runtime = undefined;
  }
  if (!runtime) {
    return work();
  }
  return runtime.traceDatabaseOperation(operation, work);
}

export async function runTimedDatabaseTransaction<T, Tx>(
  operation: 'identity_read' | 'identity_write' | 'anonymous_write',
  transaction: (callback: (tx: Tx) => Promise<T>) => Promise<T>,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return runObservedDatabaseTransaction(operation, async () => {
    const startedAt = performance.now();
    let callbackExitedAt: number | undefined;
    try {
      return await transaction(async (tx) => {
        recordDatabasePhase('acquire', performance.now() - startedAt);
        try {
          return await work(tx);
        } finally {
          callbackExitedAt = performance.now();
        }
      });
    } finally {
      if (callbackExitedAt !== undefined) {
        recordDatabasePhase('finish', performance.now() - callbackExitedAt);
      }
    }
  });
}

function recordDatabasePhase(phase: 'acquire' | 'finish', elapsedMs: number): void {
  try {
    trace.getActiveSpan()?.setAttribute(`gymtrack.db.${phase}_ms`, elapsedMs);
  } catch {
    return;
  }
}
