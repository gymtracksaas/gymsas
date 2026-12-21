import {
  getActiveTelemetryRuntime,
  skipDatabaseTiming,
  type DatabaseTimingRecorder,
  type DatabaseOperationName,
  type InternalOperationName,
  type RequestMetricName,
  type TelemetryRuntime,
} from './telemetry.runtime.js';

type TransactionOperation = Extract<DatabaseOperationName, 'identity_read' | 'identity_write' | 'anonymous_read' | 'anonymous_write'>;

export function isTransactionOperation(operation: DatabaseOperationName): operation is TransactionOperation {
  return operation === 'identity_read' || operation === 'identity_write' || operation === 'anonymous_read' || operation === 'anonymous_write';
}

export function isDatabaseTimeout(error: unknown): boolean {
  for (let depth = 0; depth < 8 && error instanceof Error; depth += 1) {
    const code = 'code' in error ? error.code : undefined;
    if (
      code === 'CONNECT_TIMEOUT' ||
      code === 'ETIMEDOUT' ||
      error.message === 'timeout exceeded when trying to connect' ||
      (code === '57014' && error.message === 'canceling statement due to statement timeout') ||
      (code === '55P03' && error.message === 'canceling statement due to lock timeout')
    ) return true;
    error = error.cause;
  }
  return false;
}

type RequestTotal =
  | 'db_statements'
  | 'db_admission_ms'
  | 'db_acquire_ms'
  | 'db_admission_rejections'
  | RequestMetricName;

const maxRequestMetrics = new Set<RequestTotal>([
  'db_pool_in_use_max',
  'db_pool_waiting_max',
  'read_overshoot_ms',
]);

export class RequestDatabaseWork {
  private readonly operations = new Set<TransactionOperation>();
  private readonly totals: Record<RequestTotal, number> = {
    db_statements: 0,
    db_admission_ms: 0,
    db_acquire_ms: 0,
    db_admission_rejections: 0,
    db_connect_ms: 0,
    db_connections_opened: 0,
    db_pool_in_use_max: 0,
    db_pool_waiting_max: 0,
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
  };
  private attempts = 0;
  private completed = 0;
  private failures = 0;
  timedOut = false;

  add(name: RequestTotal, value: number): void {
    if (!Number.isFinite(value) || value < 0) return;
    if (maxRequestMetrics.has(name)) {
      if (value > this.totals[name]) this.totals[name] = value;
      return;
    }
    this.totals[name] += value;
  }

  constructor(private readonly onSettlement: (operation: TransactionOperation, attempt: number) => void) {}

  async track<T>(operation: TransactionOperation, work: () => Promise<T>): Promise<T> {
    this.attempts += 1;
    const attempt = this.attempts;
    this.operations.add(operation);
    try {
      return await work();
    } catch (error) {
      this.failures += 1;
      try {
        this.timedOut ||= isDatabaseTimeout(error);
      } catch {}
      throw error;
    } finally {
      this.completed += 1;
      this.onSettlement(operation, attempt);
    }
  }

  snapshot() {
    return {
      db_transactions: this.attempts,
      db_repeated_transactions: this.attempts - this.operations.size,
      db_transactions_completed: this.completed,
      db_transaction_failures: this.failures,
      db_statements: this.totals.db_statements,
      db_admission_ms: roundMs(this.totals.db_admission_ms),
      db_acquire_ms: roundMs(this.totals.db_acquire_ms),
      db_admission_rejections: this.totals.db_admission_rejections,
      db_connect_ms: roundMs(this.totals.db_connect_ms),
      db_connections_opened: this.totals.db_connections_opened,
      db_pool_in_use_max: this.totals.db_pool_in_use_max,
      db_pool_waiting_max: this.totals.db_pool_waiting_max,
      auth_jwt_ms: roundMs(this.totals.auth_jwt_ms),
      auth_jwks_refreshes: this.totals.auth_jwks_refreshes,
      auth_jwks_fetch_errors: this.totals.auth_jwks_fetch_errors,
      auth_jwks_fetch_ms: roundMs(this.totals.auth_jwks_fetch_ms),
      dashboard_section_timeouts: this.totals.dashboard_section_timeouts,
      dashboard_section_failures: this.totals.dashboard_section_failures,
      dashboard_section_recoveries: this.totals.dashboard_section_recoveries,
      dashboard_sections_skipped: this.totals.dashboard_sections_skipped,
      dashboard_sections_cancelled: this.totals.dashboard_sections_cancelled,
      dashboard_deadline_exceeded: this.totals.dashboard_deadline_exceeded,
      read_deadline_exceeded: this.totals.read_deadline_exceeded,
      read_cancelled: this.totals.read_cancelled,
      read_budget_exhausted: this.totals.read_budget_exhausted,
      read_connect_timeouts: this.totals.read_connect_timeouts,
      read_lock_timeouts: this.totals.read_lock_timeouts,
      read_statement_timeouts: this.totals.read_statement_timeouts,
      read_overshoot_ms: roundMs(this.totals.read_overshoot_ms),
    };
  }
}

function roundMs(value: number): number {
  return Math.round(value * 10) / 10;
}

function activeRuntime(): TelemetryRuntime | undefined {
  try {
    return getActiveTelemetryRuntime();
  } catch {
    return undefined;
  }
}

export function recordRequestMetric(name: RequestMetricName, value: number): void {
  try {
    activeRuntime()?.recordRequestMetric?.(name, value);
  } catch {}
}

export function countDatabaseStatement(): void {
  try {
    activeRuntime()?.countDatabaseStatement?.();
  } catch {}
}

export function markAcquisitionTimeout(error: unknown): void {
  try {
    if (isDatabaseTimeout(error)) activeRuntime()?.markDatabaseTimeout?.();
  } catch {}
}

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

export async function runObservedInternalOperation<T>(
  operation: InternalOperationName,
  work: () => Promise<T>,
): Promise<T> {
  const runtime = activeRuntime();
  if (!runtime?.traceInternalOperation) return work();
  return runtime.traceInternalOperation(operation, work);
}

export async function runTimedDatabaseTransaction<T, Tx>(
  operation: TransactionOperation,
  transaction: (callback: (tx: Tx) => Promise<T>, admitted: () => void, stopWaiting: () => void) => Promise<T>,
  work: (tx: Tx) => Promise<T>,
): Promise<T> {
  return runObservedDatabaseTransaction(operation, async (recordTiming) => {
    const startedAt = performance.now();
    let callbackExitedAt: number | undefined;
    let admitted = false;
    let acquired = false;
    let waitRecorded = false;
    const stopWaiting = (elapsedMs = performance.now() - startedAt) => {
      if (waitRecorded) return;
      waitRecorded = true;
      recordTiming('acquire', elapsedMs);
    };
    const markAdmitted = () => {
      admitted = true;
      recordTiming('admission', performance.now() - startedAt);
    };
    try {
      return await transaction(async (tx) => {
        acquired = true;
        stopWaiting();
        try {
          return await work(tx);
        } finally {
          callbackExitedAt = performance.now();
        }
      }, markAdmitted, stopWaiting);
    } catch (error) {
      if (!acquired) {
        const elapsed = performance.now() - startedAt;
        if (!admitted && operation === 'identity_read') {
          recordTiming('admission', elapsed);
          recordRequestMetric('db_admission_rejections', 1);
        }
        stopWaiting(elapsed);
      }
      throw error;
    } finally {
      if (callbackExitedAt !== undefined) {
        recordTiming('finish', performance.now() - callbackExitedAt);
      }
    }
  });
}
