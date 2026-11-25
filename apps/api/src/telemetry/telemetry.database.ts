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
