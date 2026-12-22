import { sql } from 'drizzle-orm';
import type { Response } from 'express';

import { recordRequestMetric } from '../telemetry/telemetry.database.js';
import type { RequestMetricName } from '../telemetry/telemetry.runtime.js';
import type { DatabaseTransaction, IdentityReadBudget } from './database.service.js';

const READ_REQUEST_BUDGET_MS = 8_000;
const READ_CLEANUP_RESERVE_MS = 1_000;
const READ_ACQUISITION_TIMEOUT_MS = 2_000;
const READ_STATEMENT_TIMEOUT_MS = 5_000;
const READ_LOCK_TIMEOUT_MS = 2_000;

export const EXPORT_READ_LIMITS = { requestBudgetMs: 60_000, statementTimeoutMs: 30_000 } as const;

type ReadLimits = { requestBudgetMs: number; statementTimeoutMs: number };

const DEFAULT_READ_LIMITS: ReadLimits = {
  requestBudgetMs: READ_REQUEST_BUDGET_MS,
  statementTimeoutMs: READ_STATEMENT_TIMEOUT_MS,
};

export class ReadBudgetExhausted extends Error {
  readonly code = 'ETIMEDOUT';

  constructor() {
    super('Read request budget exhausted');
  }
}

export class ReadDeadlineExceeded extends Error {
  readonly code = 'ETIMEDOUT';

  constructor() {
    super('Read request deadline exceeded');
  }
}

export class ReadRequestCancelled extends Error {
  readonly code = 'ECONNRESET';

  constructor() {
    super('Read request closed by the client');
  }
}

type ClosableResponse = Pick<Response, 'on' | 'off' | 'destroyed' | 'writableEnded'>;

const configuredStatementTimeouts = new WeakMap<object, number>();

export function remainingReadMs(deadline: number): number {
  const remainingMs = Math.floor(deadline - performance.now());
  if (remainingMs < 1) throw new ReadBudgetExhausted();
  return remainingMs;
}

export function noteStatementTimeout(tx: object, timeoutMs: number): void {
  configuredStatementTimeouts.set(tx, timeoutMs);
}

function boundedTimeoutMs(timeoutMs: number): number {
  const bounded = Math.trunc(timeoutMs);
  if (!Number.isSafeInteger(bounded) || bounded < 1) throw new RangeError('Invalid statement timeout');
  return bounded;
}

export function localStatementTimeoutSql(timeoutMs: number) {
  return sql.raw(`SET LOCAL statement_timeout = '${boundedTimeoutMs(timeoutMs)}ms'`);
}

export function statementTimeoutConfigSql(timeoutMs: number) {
  return sql.raw(`set_config('statement_timeout', '${boundedTimeoutMs(timeoutMs)}ms', true)`);
}

export async function reserveReadStatement(tx: DatabaseTransaction, budget: IdentityReadBudget | undefined): Promise<void> {
  if (!budget) return;
  budget.signal.throwIfAborted();
  if (budget.deadline === undefined) return;
  const timeoutMs = Math.min(budget.statementTimeoutMs, remainingReadMs(budget.deadline));
  if (timeoutMs >= (configuredStatementTimeouts.get(tx) ?? Number.POSITIVE_INFINITY)) return;
  await tx.execute(localStatementTimeoutSql(timeoutMs));
  configuredStatementTimeouts.set(tx, timeoutMs);
  budget.signal.throwIfAborted();
  remainingReadMs(budget.deadline);
}

function readFailureMetric(error: unknown): RequestMetricName | undefined {
  for (let depth = 0; depth < 8 && error instanceof Error; depth += 1) {
    if (error instanceof ReadBudgetExhausted) return 'read_budget_exhausted';
    const code = 'code' in error ? error.code : undefined;
    if (code === 'CONNECT_TIMEOUT' || error.message === 'timeout exceeded when trying to connect') return 'read_connect_timeouts';
    if (code === '55P03' && error.message === 'canceling statement due to lock timeout') return 'read_lock_timeouts';
    if (code === '57014' && error.message === 'canceling statement due to statement timeout') return 'read_statement_timeouts';
    error = error.cause;
  }
  return undefined;
}

export function recordReadFailure(error: unknown): void {
  const metric = readFailureMetric(error);
  if (metric) recordRequestMetric(metric, 1);
}

export async function boundedRead<T>(
  response: ClosableResponse,
  work: (budget: IdentityReadBudget) => Promise<T>,
  limits: ReadLimits = DEFAULT_READ_LIMITS,
): Promise<T> {
  const startedAt = performance.now();
  const expiry = new AbortController();
  const disconnect = new AbortController();
  const timer = setTimeout(() => expiry.abort(new ReadDeadlineExceeded()), limits.requestBudgetMs);
  const onClose = () => {
    if (!response.writableEnded) disconnect.abort(new ReadRequestCancelled());
  };
  response.on('close', onClose);
  if (response.destroyed) onClose();
  try {
    return await work({
      acquisitionTimeoutMs: READ_ACQUISITION_TIMEOUT_MS,
      statementTimeoutMs: limits.statementTimeoutMs,
      lockTimeoutMs: READ_LOCK_TIMEOUT_MS,
      signal: AbortSignal.any([disconnect.signal, expiry.signal]),
      deadline: startedAt + limits.requestBudgetMs - READ_CLEANUP_RESERVE_MS,
    });
  } catch (error) {
    if (expiry.signal.aborted) recordRequestMetric('read_deadline_exceeded', 1);
    else if (disconnect.signal.aborted) recordRequestMetric('read_cancelled', 1);
    throw error;
  } finally {
    clearTimeout(timer);
    response.off('close', onClose);
    recordRequestMetric('read_overshoot_ms', Math.max(0, performance.now() - startedAt - limits.requestBudgetMs));
  }
}
