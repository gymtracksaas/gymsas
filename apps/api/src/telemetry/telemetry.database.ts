import {
  getActiveTelemetryRuntime,
  skipDatabaseTiming,
  type DatabaseTimingRecorder,
  type DatabaseOperationName,
  type TelemetryRuntime,
} from './telemetry.runtime.js';

type TransactionOperation = Extract<DatabaseOperationName, 'identity_read' | 'identity_write' | 'anonymous_write'>;

export function isTransactionOperation(operation: DatabaseOperationName): operation is TransactionOperation {
  return operation === 'identity_read' || operation === 'identity_write' || operation === 'anonymous_write';
}

function isDatabaseTimeout(error: unknown): boolean {
  for (let depth = 0; depth < 8 && error instanceof Error; depth += 1) {
    const code = 'code' in error ? error.code : undefined;
    if (
      code === 'CONNECT_TIMEOUT' ||
      code === 'ETIMEDOUT' ||
      (code === '57014' && error.message === 'canceling statement due to statement timeout') ||
      (code === '55P03' && error.message === 'canceling statement due to lock timeout')
    ) return true;
    error = error.cause;
  }
  return false;
}

export class RequestDatabaseWork {
  private readonly operations = new Set<TransactionOperation>();
  private attempts = 0;
  private completed = 0;
  timedOut = false;

  constructor(private readonly onSettlement: (operation: TransactionOperation, attempt: number) => void) {}

  async track<T>(operation: TransactionOperation, work: () => Promise<T>): Promise<T> {
    this.attempts += 1;
    const attempt = this.attempts;
    this.operations.add(operation);
    try {
      return await work();
    } catch (error) {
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
    };
  }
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

export async function runTimedDatabaseTransaction<T, Tx>(
  operation: TransactionOperation,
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
