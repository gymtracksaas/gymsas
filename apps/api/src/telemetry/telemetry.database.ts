import {
  getActiveTelemetryRuntime,
  type DatabaseOperationName,
} from './telemetry.runtime.js';

export async function runObservedDatabaseTransaction<T>(
  operation: DatabaseOperationName,
  work: () => Promise<T>,
): Promise<T> {
  const runtime = getActiveTelemetryRuntime();
  if (!runtime) {
    return work();
  }
  return runtime.traceDatabaseOperation(operation, work);
}