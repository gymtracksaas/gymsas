import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { loadavg } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';
import { sql } from 'drizzle-orm';

import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import type { PermissionKey } from '../../src/authorization/permission-catalog.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { MeService } from '../../src/me/me.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { classifyUnexpectedException } from '../../src/telemetry/telemetry.errors.js';
import { getActiveTelemetryRuntime, setActiveTelemetryRuntime, type DatabaseOperationName, type RequestMetricName, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { CustomerDomainError } from '../../src/customer-domain/errors/customer-domain.error.js';
import { HttpException } from '@nestjs/common';
import type { CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { customerFixture } from '../support/customer-postgres-harness.js';
import { compareSummary, loadSummaryOracle } from './dashboard-oracle.js';
import {
  CASABLANCA,
  compareLedgerPage,
  expectedLedgerPage,
  incidentFilterCases,
  incidentOtherOrganizationId,
  incidentOrganizationId,
  incidentOtherOwnerId,
  incidentOwnerId,
  incidentPayments,
  incidentRevokedId,
  incidentSiteCasablancaId,
  incidentSiteTokyoId,
  incidentStaffId,
  ramadanFilterCases,
  ramadanPayments,
  siteLocalDate,
  type LedgerFilter,
} from './ledger-fixture.js';
import { loadLedgerOracle } from './ledger-oracle.js';
import { deterministicId, roundMs, summary } from './perf-stats.js';

type Admin = CustomerPostgresHarness['admin'];
type Mode = 'acceptance' | 'stress';
type Phase = 'admission' | 'acquire' | 'finish';

export type FinancialScale = { warmRuns: number; warmupRuns: number; concurrency: number };
export type FinancialContext = {
  admin: Admin;
  observer: Admin;
  database: DatabaseService;
  freshDatabase: () => DatabaseService;
  scale: FinancialScale;
  mode: Mode;
  statistics: boolean;
  anchor: Date;
};

type AttemptProbe = {
  operations: string[];
  operationMs: Record<string, number>;
  phases: Record<Phase, number[]>;
  statements: number;
  transactions: number;
  unexpectedReports: number;
  timeouts: number;
  admissionRejections: number;
  poolInUse: number;
  poolWaiting: number;
  connectMs: number;
  connectionsOpened: number;
  rawError?: unknown;
};

function newProbe(): AttemptProbe {
  return {
    operations: [], operationMs: {}, phases: { admission: [], acquire: [], finish: [] },
    statements: 0, transactions: 0, unexpectedReports: 0, timeouts: 0, admissionRejections: 0,
    poolInUse: 0, poolWaiting: 0, connectMs: 0, connectionsOpened: 0,
  };
}

const probeStore = new AsyncLocalStorage<AttemptProbe>();
type MixedRoute = { name: string; family: 'ledger' | 'dashboard' | 'context' };
type ActiveMixedOperations = Map<AttemptProbe, { route: MixedRoute; depth: number }>;

// Count overlap at the traced DB-operation boundary (including admission/acquisition), not at Promise launch.
const mixedAttemptStore = new AsyncLocalStorage<{
  route: MixedRoute;
  active: ActiveMixedOperations;
  overlapped: Set<string>;
}>();

const probeRuntime: TelemetryRuntime = {
  reportUnexpectedError: () => {
    const probe = probeStore.getStore();
    if (probe) probe.unexpectedReports += 1;
  },
  traceDatabaseOperation: async <T>(operation: DatabaseOperationName, work: (record: (phase: Phase, elapsedMs: number) => void) => Promise<T>) => {
    const probe = probeStore.getStore();
    if (!probe) return work(() => undefined);
    probe.operations.push(operation);
    if (operation === 'identity_read' || operation === 'identity_write') probe.transactions += 1;
    const mixed = mixedAttemptStore.getStore();
    if (mixed) {
      const current = mixed.active.get(probe);
      if (current) {
        current.depth += 1;
      } else {
        for (const other of mixed.active.values()) {
          // Neither two variants of the ledger route nor two non-ledger routes
          // prove the intended ledger-versus-other workload overlap.
          if ((other.route.family === 'ledger') === (mixed.route.family === 'ledger')) continue;
          mixed.overlapped.add(other.route.name);
          mixed.overlapped.add(mixed.route.name);
        }
        mixed.active.set(probe, { route: mixed.route, depth: 1 });
      }
    }
    const started = performance.now();
    try {
      return await work((phase, elapsedMs) => {
        probe.phases[phase].push(elapsedMs);
      });
    } catch (error) {
      probe.rawError ??= error;
      throw error;
    } finally {
      probe.operationMs[operation] = (probe.operationMs[operation] ?? 0) + (performance.now() - started);
      if (mixed) {
        const current = mixed.active.get(probe);
        if (current) {
          current.depth -= 1;
          if (current.depth === 0) mixed.active.delete(probe);
        }
      }
    }
  },
  countDatabaseStatement: () => {
    const probe = probeStore.getStore();
    if (probe) probe.statements += 1;
  },
  markDatabaseTimeout: () => {
    const probe = probeStore.getStore();
    if (probe) probe.timeouts += 1;
  },
  recordRequestMetric: (name: RequestMetricName, value: number) => {
    const probe = probeStore.getStore();
    if (!probe) return;
    if (name === 'db_admission_rejections') probe.admissionRejections += value;
    if (name === 'db_pool_in_use_max') probe.poolInUse = Math.max(probe.poolInUse, value);
    if (name === 'db_pool_waiting_max') probe.poolWaiting = Math.max(probe.poolWaiting, value);
    if (name === 'db_connect_ms') probe.connectMs += value;
    if (name === 'db_connections_opened') probe.connectionsOpened += value;
  },
};

export type ErrorClassification = {
  category: string;
  sqlstate?: string;
  code?: string;
  status?: number;
};

function errorChain(error: unknown): { code?: string; message?: string }[] {
  const found: { code?: string; message?: string }[] = [];
  const seen = new Set<unknown>();
  const queue: unknown[] = [error];
  for (let index = 0; index < queue.length && index < 32; index += 1) {
    const current = queue[index];
    if (!current || typeof current !== 'object' || seen.has(current)) continue;
    seen.add(current);
    const record = current as { code?: unknown; message?: unknown; cause?: unknown; errors?: unknown };
    found.push({
      ...(typeof record.code === 'string' ? { code: record.code } : {}),
      ...(typeof record.message === 'string' ? { message: record.message } : {}),
    });
    if (record.cause !== undefined) queue.push(record.cause);
    if (Array.isArray(record.errors)) for (const entry of record.errors) queue.push(entry);
  }
  return found;
}

function classifyAttemptError(error: unknown, probe: AttemptProbe): ErrorClassification {
  const chain = errorChain(error);
  const metadata = classifyUnexpectedException(error);
  const sqlstateCandidate = metadata.pgCode ?? chain.find((entry) => entry.code && /^[0-9A-Z]{5}$/.test(entry.code))?.code;
  const sqlstate = sqlstateCandidate && /^[0-9A-Z]{5}$/.test(sqlstateCandidate) ? sqlstateCandidate : undefined;
  const messages = chain.map((entry) => entry.message ?? '').join(' ');
  const response = error instanceof HttpException ? error.getResponse() : undefined;
  const responseCode = response && typeof response === 'object' && 'code' in response && typeof response.code === 'string'
    ? response.code : undefined;
  const status = error instanceof HttpException ? error.getStatus() : undefined;
  let category = 'unexpected';
  if (sqlstate === '57014') {
    // The service translates database exceptions to sanitized HTTP errors; retain
    // the request-local traced driver cause for classification, never reporting its text.
    const cancellationMessages = [...chain, ...errorChain(probe.rawError)]
      .filter((entry) => entry.code === '57014')
      .map((entry) => entry.message);
    const statementTimeout = cancellationMessages.includes('canceling statement due to statement timeout');
    const userCancellation = cancellationMessages.includes('canceling statement due to user request');
    category = statementTimeout === userCancellation
      ? 'query_cancelled'
      : statementTimeout ? 'statement_timeout' : 'user_cancellation';
  } else if (sqlstate === '55P03') {
    category = messages.includes('lock timeout') ? 'lock_timeout' : 'lock_unavailable';
  } else if (sqlstate) {
    category = sqlstate.startsWith('08') ? 'connection_failure' : 'database_failure';
  } else if (chain.some((entry) => entry.code === 'ETIMEDOUT') || messages.includes('timeout exceeded when trying to connect')) {
    category = probe.admissionRejections > 0 ? 'admission_deadline' : 'acquisition_deadline';
  } else if (error instanceof CustomerDomainError) {
    const responseRecord = error.getResponse() as { code?: unknown };
    const code = typeof responseRecord.code === 'string' ? responseRecord.code : undefined;
    category = code === 'FORBIDDEN' ? 'forbidden' : error.getStatus() === 503 ? 'service_unavailable' : 'domain_error';
  } else if (error instanceof HttpException) {
    category = status === 403 ? 'forbidden' : status === 401 ? 'unauthenticated' : 'http_error';
  }
  return {
    category,
    ...(sqlstate ? { sqlstate } : {}),
    ...(responseCode ? { code: responseCode } : {}),
    ...(status !== undefined ? { status } : {}),
  };
}

export type AttemptMetrics = {
  outcome: 'correct' | 'degraded' | 'failed';
  latency_ms: number;
  mismatch_count: number;
  mismatches: string[];
  error?: ErrorClassification;
  admission_ms: number | null;
  acquire_ms: number | null;
  transaction_ms: number | null;
  ledger_ms: number | null;
  scope_ms: number | null;
  gate_ms: number | null;
  finish_ms: number | null;
  statements: number;
  transactions: number;
  unexpected_reports: number;
  timeouts: number;
  admission_rejections: number;
  pool_in_use_max: number;
  pool_waiting_max: number;
  connect_ms: number;
  connections_opened: number;
  operations: string[];
};

function firstPhase(values: number[]): number | null {
  return values[0] === undefined ? null : roundMs(values[0]);
}

function makeMetrics(probe: AttemptProbe, latencyMs: number, outcome: AttemptMetrics['outcome'], mismatches: string[], error?: ErrorClassification): AttemptMetrics {
  const op = (name: string) => (probe.operationMs[name] === undefined ? null : roundMs(probe.operationMs[name]));
  return {
    outcome,
    latency_ms: roundMs(latencyMs),
    mismatch_count: mismatches.length,
    mismatches: mismatches.slice(0, 5),
    ...(error ? { error } : {}),
    admission_ms: firstPhase(probe.phases.admission),
    acquire_ms: firstPhase(probe.phases.acquire),
    transaction_ms: op('identity_read'),
    ledger_ms: op('payments_ledger'),
    scope_ms: op('customer_scope'),
    gate_ms: op('credential_gate'),
    finish_ms: firstPhase(probe.phases.finish),
    statements: probe.statements,
    transactions: probe.transactions,
    unexpected_reports: probe.unexpectedReports,
    timeouts: probe.timeouts,
    admission_rejections: probe.admissionRejections,
    pool_in_use_max: probe.poolInUse,
    pool_waiting_max: probe.poolWaiting,
    connect_ms: roundMs(probe.connectMs),
    connections_opened: probe.connectionsOpened,
    operations: [...probe.operations],
  };
}

let activeProbeAttempts = 0;
let runtimeBeforeProbeAttempts: TelemetryRuntime | undefined;

function enterProbeRuntime() {
  if (activeProbeAttempts === 0) {
    runtimeBeforeProbeAttempts = getActiveTelemetryRuntime();
    setActiveTelemetryRuntime(probeRuntime);
  }
  activeProbeAttempts += 1;
}

function leaveProbeRuntime() {
  activeProbeAttempts -= 1;
  if (activeProbeAttempts === 0) {
    setActiveTelemetryRuntime(runtimeBeforeProbeAttempts);
    runtimeBeforeProbeAttempts = undefined;
  }
}

export async function observeAttempt<T>(
  work: () => Promise<T>,
  validate: (value: T) => string[],
): Promise<{ metrics: AttemptMetrics; value?: T }> {
  const probe = newProbe();
  const started = performance.now();
  enterProbeRuntime();
  try {
    try {
      const value = await probeStore.run(probe, work);
      const latency = performance.now() - started;
      let mismatches: string[];
      try {
        mismatches = validate(value);
      } catch (error) {
        mismatches = [`validator error: ${error instanceof Error ? error.message : String(error)}`];
      }
      return { metrics: makeMetrics(probe, latency, mismatches.length === 0 ? 'correct' : 'degraded', mismatches), value };
    } catch (error) {
      const latency = performance.now() - started;
      return { metrics: makeMetrics(probe, latency, 'failed', [], classifyAttemptError(error, probe)) };
    }
  } finally {
    leaveProbeRuntime();
  }
}

function deferred<T>() {
  let resolve!: (value: T | PromiseLike<T>) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function mean(values: number[]): number | null {
  return values.length === 0 ? null : roundMs(values.reduce((sum, value) => sum + value, 0) / values.length);
}

export function summarizeAttempts(attempts: readonly AttemptMetrics[], wallSeconds?: number) {
  const correct = attempts.filter((entry) => entry.outcome === 'correct');
  const failed = attempts.filter((entry) => entry.outcome === 'failed');
  const degraded = attempts.filter((entry) => entry.outcome === 'degraded');
  const numeric = (field: 'admission_ms' | 'acquire_ms' | 'transaction_ms' | 'ledger_ms' | 'scope_ms' | 'gate_ms' | 'finish_ms' | 'statements' | 'transactions') => {
    const values = attempts.flatMap((entry) => {
      const value = entry[field];
      return typeof value === 'number' ? [value] : [];
    });
    return field === 'statements' || field === 'transactions'
      ? mean(values)
      : summary(values);
  };
  const errorCounts: Record<string, number> = {};
  const sqlstates: Record<string, number> = {};
  for (const entry of attempts) {
    if (entry.error) errorCounts[entry.error.category] = (errorCounts[entry.error.category] ?? 0) + 1;
    if (entry.error?.sqlstate) sqlstates[entry.error.sqlstate] = (sqlstates[entry.error.sqlstate] ?? 0) + 1;
  }
  const seconds = wallSeconds ?? attempts.reduce((sum, entry) => sum + entry.latency_ms, 0) / 1000;
  const rate = (count: number) => (seconds > 0 ? roundMs(count / seconds) : null);
  return {
    attempted: attempts.length,
    completed_correctly: correct.length,
    failed: failed.length,
    degraded: degraded.length,
    latency: summary(attempts.map((entry) => entry.latency_ms)),
    correct_latency: summary(correct.map((entry) => entry.latency_ms)),
    failed_latency: summary(failed.map((entry) => entry.latency_ms)),
    admission: numeric('admission_ms'),
    acquire: numeric('acquire_ms'),
    transaction: numeric('transaction_ms'),
    ledger: numeric('ledger_ms'),
    scope: numeric('scope_ms'),
    gate: numeric('gate_ms'),
    finish: numeric('finish_ms'),
    statements_per_attempt: numeric('statements'),
    transactions_per_attempt: numeric('transactions'),
    admission_rejections: attempts.reduce((sum, entry) => sum + entry.admission_rejections, 0),
    timeouts: attempts.reduce((sum, entry) => sum + entry.timeouts, 0),
    unexpected_reports: attempts.reduce((sum, entry) => sum + entry.unexpected_reports, 0),
    pool_in_use_max: Math.max(0, ...attempts.map((entry) => entry.pool_in_use_max)),
    pool_waiting_max: Math.max(0, ...attempts.map((entry) => entry.pool_waiting_max)),
    connect_ms: attempts.reduce((sum, entry) => sum + entry.connect_ms, 0),
    connections_opened: attempts.reduce((sum, entry) => sum + entry.connections_opened, 0),
    error_categories: errorCounts,
    sqlstates,
    attempted_per_s: rate(attempts.length),
    completed_correctly_per_s: rate(correct.length),
  };
}

export function hostDetails() {
  const read = (path: string) => {
    try {
      return readFileSync(path, 'utf8').trim();
    } catch {
      return null;
    }
  };
  const meminfo = read('/proc/meminfo');
  const memory: Record<string, number> = {};
  if (meminfo) {
    for (const line of meminfo.split('\n')) {
      const match = /^([A-Za-z_()]+):\s+(\d+)/.exec(line);
      if (match && ['MemTotal', 'MemFree', 'MemAvailable', 'SwapTotal', 'SwapFree', 'Dirty', 'Writeback'].includes(match[1]!)) {
        memory[match[1]!] = Number(match[2]);
      }
    }
  }
  return {
    load_average: loadavg().map((value) => roundMs(value)),
    memory_kib: memory,
    cpu_pressure: read('/proc/pressure/cpu'),
    memory_pressure: read('/proc/pressure/memory'),
    io_pressure: read('/proc/pressure/io'),
  };
}

type StatementTotals = {
  calls: number;
  plan: number;
  exec: number;
  hit: number;
  read: number;
  tempRead: number;
  tempWritten: number;
  rows: number;
};

async function statementSnapshot(admin: Admin): Promise<StatementTotals> {
  const [row] = await admin<{
    calls: string; plan: number; exec: number; hit: string; read: string; temp_read: string; temp_written: string; rows: string;
  }[]>`
    SELECT coalesce(sum(calls), 0)::text AS calls, coalesce(sum(total_plan_time), 0) AS plan,
      coalesce(sum(total_exec_time), 0) AS exec, coalesce(sum(shared_blks_hit), 0)::text AS hit,
      coalesce(sum(shared_blks_read), 0)::text AS read, coalesce(sum(temp_blks_read), 0)::text AS temp_read,
      coalesce(sum(temp_blks_written), 0)::text AS temp_written, coalesce(sum(rows), 0)::text AS rows
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
  return {
    calls: Number(row?.calls ?? 0), plan: Number(row?.plan ?? 0), exec: Number(row?.exec ?? 0),
    hit: Number(row?.hit ?? 0), read: Number(row?.read ?? 0), tempRead: Number(row?.temp_read ?? 0),
    tempWritten: Number(row?.temp_written ?? 0), rows: Number(row?.rows ?? 0),
  };
}

function statementDelta(before: StatementTotals, after: StatementTotals, attempts: number) {
  const divide = (value: number) => (attempts > 0 ? roundMs(value / attempts) : null);
  return {
    stat_calls_per_attempt: divide(after.calls - before.calls),
    rows_per_attempt: divide(after.rows - before.rows),
    planning_ms_per_attempt: divide(after.plan - before.plan),
    execution_ms_per_attempt: divide(after.exec - before.exec),
    shared_hit_per_attempt: divide(after.hit - before.hit),
    shared_read_per_attempt: divide(after.read - before.read),
    temp_read_per_attempt: divide(after.tempRead - before.tempRead),
    temp_written_per_attempt: divide(after.tempWritten - before.tempWritten),
  };
}

async function databaseSnapshot(admin: Admin) {
  const [row] = await admin<{
    xact_commit: string; xact_rollback: string; blk_read_time: number; blk_write_time: number;
    temp_files: string; temp_bytes: string; deadlocks: string; conflicts: string;
  }[]>`
    SELECT xact_commit::text AS xact_commit, xact_rollback::text AS xact_rollback,
      blk_read_time AS blk_read_time, blk_write_time AS blk_write_time,
      temp_files::text AS temp_files, temp_bytes::text AS temp_bytes,
      deadlocks::text AS deadlocks, conflicts::text AS conflicts
    FROM pg_stat_database WHERE datname = current_database()`;
  return {
    xact_commit: Number(row?.xact_commit ?? 0),
    xact_rollback: Number(row?.xact_rollback ?? 0),
    blk_read_time_ms: Number(row?.blk_read_time ?? 0),
    blk_write_time_ms: Number(row?.blk_write_time ?? 0),
    temp_files: Number(row?.temp_files ?? 0),
    temp_bytes: Number(row?.temp_bytes ?? 0),
    deadlocks: Number(row?.deadlocks ?? 0),
    conflicts: Number(row?.conflicts ?? 0),
  };
}

function databaseDelta(
  before: Awaited<ReturnType<typeof databaseSnapshot>>,
  after: Awaited<ReturnType<typeof databaseSnapshot>>,
) {
  return {
    xact_commit: after.xact_commit - before.xact_commit,
    xact_rollback: after.xact_rollback - before.xact_rollback,
    blk_read_time_ms: roundMs(after.blk_read_time_ms - before.blk_read_time_ms),
    blk_write_time_ms: roundMs(after.blk_write_time_ms - before.blk_write_time_ms),
    temp_files: after.temp_files - before.temp_files,
    temp_bytes: after.temp_bytes - before.temp_bytes,
    deadlocks: after.deadlocks - before.deadlocks,
    conflicts: after.conflicts - before.conflicts,
  };
}

function mismatchFailure(label: string, mismatches: string[]): string {
  const sample = mismatches.slice(0, 3).join('; ');
  return `${label}: ${mismatches.length} mismatch(es)${sample ? `: ${sample}` : ''}`;
}

async function runMeasuredScenario<T>(
  context: FinancialContext,
  options: {
    name: string;
    work: () => Promise<T>;
    validate: (value: T) => string[];
    failures: string[];
  },
): Promise<{
  warmup: { attempted: number; failed: number; degraded: number };
  summary: ReturnType<typeof summarizeAttempts>;
  database: ReturnType<typeof statementDelta> | null;
}> {
  const { scale, mode, admin, statistics } = context;
  const warmup = { attempted: 0, failed: 0, degraded: 0 };
  for (let run = 0; run < scale.warmupRuns; run += 1) {
    const { metrics } = await observeAttempt(options.work, options.validate);
    warmup.attempted += 1;
    if (metrics.outcome === 'failed') {
      warmup.failed += 1;
      options.failures.push(`${options.name}: warm-up ${run} failed (${metrics.error?.category ?? 'unknown'}${metrics.error?.sqlstate ? ` ${metrics.error.sqlstate}` : ''})`);
    } else if (metrics.outcome === 'degraded') {
      warmup.degraded += 1;
      options.failures.push(mismatchFailure(`${options.name} warm-up ${run}`, metrics.mismatches));
    }
    if (mode === 'acceptance' && metrics.outcome !== 'correct') break;
  }
  const warmupBlocked = mode === 'acceptance' && (warmup.failed > 0 || warmup.degraded > 0);
  const before = statistics && !warmupBlocked ? await statementSnapshot(admin) : undefined;
  const attempts: AttemptMetrics[] = [];
  for (let run = 0; !warmupBlocked && run < scale.warmRuns; run += 1) {
    const { metrics } = await observeAttempt(options.work, options.validate);
    attempts.push(metrics);
    if (metrics.outcome === 'failed') {
      options.failures.push(`${options.name}: attempt ${run} failed (${metrics.error?.category ?? 'unknown'}${metrics.error?.sqlstate ? ` ${metrics.error.sqlstate}` : ''})`);
    } else if (metrics.outcome === 'degraded') {
      options.failures.push(mismatchFailure(`${options.name} attempt ${run}`, metrics.mismatches));
    }
    if (mode === 'acceptance' && metrics.outcome !== 'correct') break;
  }
  const after = before ? await statementSnapshot(admin) : undefined;
  return {
    warmup,
    summary: summarizeAttempts(attempts),
    database: before && after ? statementDelta(before, after, attempts.length) : null,
  };
}

function ledgerService(context: FinancialContext, database = context.database): FinancialReadService {
  return new FinancialReadService(database, new RbacRolloutState(['payments.read', 'periods.read'] as PermissionKey[]));
}

function normalizeTimestamp(value: Date | string): string {
  return new Date(value).toISOString();
}

export async function verifyIncidentFixtureFrozen(admin: Admin) {
  const rows = await admin<{
    id: string;
    membership_period_id: string;
    amount_minor: string;
    received_at: Date | string;
    recorded_at: Date | string;
    recorded_by_auth_user_id: string;
    collected_site_id: string;
  }[]>`
    SELECT id, membership_period_id, amount_minor::text AS amount_minor,
      received_at, recorded_at, recorded_by_auth_user_id, collected_site_id
    FROM app.payments
    WHERE organization_id = ${incidentOrganizationId}
    ORDER BY id`;
  const mismatches: string[] = [];
  if (rows.length !== incidentPayments.length) {
    mismatches.push(`expected ${incidentPayments.length} rows got ${rows.length}`);
  }
  const expectedById = new Map(incidentPayments.map((payment) => [payment.id, payment]));
  for (const row of rows) {
    const expectedPayment = expectedById.get(row.id);
    if (!expectedPayment) {
      mismatches.push(`unexpected payment ${row.id}`);
      continue;
    }
    expectedById.delete(row.id);
    if (row.membership_period_id !== expectedPayment.periodId) mismatches.push(`${row.id}: membership period moved`);
    if (row.amount_minor !== expectedPayment.amountMinor) {
      mismatches.push(`${row.id}: amount expected ${expectedPayment.amountMinor} got ${row.amount_minor}`);
    }
    const expectedReceivedAt = expectedPayment.receivedAtExpected ?? expectedPayment.receivedAt;
    if (expectedReceivedAt !== null && normalizeTimestamp(row.received_at) !== normalizeTimestamp(expectedReceivedAt)) {
      mismatches.push(`${row.id}: received_at differs`);
    }
    if (normalizeTimestamp(row.recorded_at) !== normalizeTimestamp(expectedPayment.recordedAt)) {
      mismatches.push(`${row.id}: recorded_at differs`);
    }
    if (row.recorded_by_auth_user_id !== expectedPayment.recordedByAuthUserId) {
      mismatches.push(`${row.id}: recorded_by_auth_user_id differs`);
    }
    if (row.collected_site_id !== expectedPayment.collectedSiteId) {
      mismatches.push(`${row.id}: collected_site_id differs`);
    }
  }
  for (const id of expectedById.keys()) mismatches.push(`missing payment ${id}`);
  const reversals = await admin<{
    payment_id: string;
    reason: string;
    reversed_at: Date | string;
    reversed_by_auth_user_id: string;
  }[]>`
    SELECT payment_id, reason, reversed_at, reversed_by_auth_user_id
    FROM app.payment_reversals
    WHERE organization_id = ${incidentOrganizationId}
    ORDER BY payment_id`;
  const expectedReversals = incidentPayments.flatMap((payment) => payment.reversal
    ? [{
      paymentId: payment.id,
      reason: payment.reversal.reason,
      reversedAt: payment.reversal.reversedAt,
      reversedByAuthUserId: payment.recordedByAuthUserId,
    }]
    : []);
  if (reversals.length !== expectedReversals.length) {
    mismatches.push(`expected ${expectedReversals.length} reversals got ${reversals.length}`);
  }
  const expectedReversalById = new Map(expectedReversals.map((reversal) => [reversal.paymentId, reversal]));
  for (const reversal of reversals) {
    const expectedReversal = expectedReversalById.get(reversal.payment_id);
    if (!expectedReversal) {
      mismatches.push(`unexpected reversal for ${reversal.payment_id}`);
      continue;
    }
    expectedReversalById.delete(reversal.payment_id);
    if (reversal.reason !== expectedReversal.reason) mismatches.push(`${reversal.payment_id}: reversal reason differs`);
    if (normalizeTimestamp(reversal.reversed_at) !== normalizeTimestamp(expectedReversal.reversedAt)) {
      mismatches.push(`${reversal.payment_id}: reversal timestamp differs`);
    }
    if (reversal.reversed_by_auth_user_id !== expectedReversal.reversedByAuthUserId) {
      mismatches.push(`${reversal.payment_id}: reversed_by_auth_user_id differs`);
    }
  }
  for (const paymentId of expectedReversalById.keys()) mismatches.push(`missing reversal for ${paymentId}`);
  return { expected: incidentPayments.length, observed: rows.length, mismatches };
}

export async function measureIncidentLedger(context: FinancialContext) {
  const admin = context.admin;
  const mode = context.mode;
  const failures: string[] = [];
  const frozenBefore = await verifyIncidentFixtureFrozen(admin);
  if (frozenBefore.observed !== frozenBefore.expected) failures.push(`incident fixture frozen count expected ${frozenBefore.expected} got ${frozenBefore.observed}`);
  if (frozenBefore.mismatches.length > 0) failures.push(...frozenBefore.mismatches.map((mismatch) => `incident fixture frozen before: ${mismatch}`));
  const service = ledgerService(context);
  const cases: Record<string, { filter: LedgerFilter; result: Awaited<ReturnType<typeof runMeasuredScenario>>; expected_count: number }> = {};
  for (const [name, filter] of Object.entries(incidentFilterCases)) {
    const expected = expectedLedgerPage(incidentPayments, filter, 25, 0);
    const result = await runMeasuredScenario(context, {
      name: `incident.${name}`,
      work: () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 25, offset: 0, ...filter, view: 'ledger' }),
      validate: (value) => compareLedgerPage(value, expected),
      failures,
    });
    cases[name] = { filter, result, expected_count: expected.items.length };
    if (mode === 'acceptance' && failures.length > 0) break;
  }

  const paginationPages: { offset: number; ids: string[]; hasMore: boolean; mismatches: string[] }[] = [];
  const paginatedIds: string[] = [];
  for (let offset = 0; offset < incidentPayments.length; offset += 2) {
    const expected = expectedLedgerPage(incidentPayments, {}, 2, offset);
    const { metrics, value } = await observeAttempt(
      () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 2, offset, view: 'ledger' }),
      (page) => compareLedgerPage(page, expected),
    );
    const ids = value ? value.items.map((item) => item.id) : [];
    paginatedIds.push(...ids);
    paginationPages.push({ offset, ids, hasMore: value?.hasMore ?? false, mismatches: metrics.mismatches });
    if (metrics.outcome !== 'correct') {
      failures.push(metrics.outcome === 'failed'
        ? `incident.pagination offset ${offset}: failed (${metrics.error?.category ?? 'unknown'})`
        : mismatchFailure(`incident.pagination offset ${offset}`, metrics.mismatches));
      if (mode === 'acceptance') break;
    }
  }
  const fullExpected = expectedLedgerPage(incidentPayments, {}, 25, 0);
  if (paginatedIds.length !== incidentPayments.length || new Set(paginatedIds).size !== incidentPayments.length || paginatedIds.join() !== fullExpected.matchingIds.join()) {
    failures.push('incident.pagination: duplicates, omissions or unstable order across page size two');
  }
  const pageFlagsCorrect = paginationPages.every((page) => page.hasMore === (page.offset + 2 < incidentPayments.length));
  if (!pageFlagsCorrect) failures.push('incident.pagination: hasMore flags are wrong');

  const authorization: Record<string, { expected: 'denied' | 'permitted'; passed: boolean; metrics?: AttemptMetrics; details: string[] }> = {};
  const deniedChecks: { name: string; user: string; organization: string; filter: LedgerFilter }[] = [
    { name: 'staff_ledger', user: incidentStaffId, organization: incidentOrganizationId, filter: { receivedFrom: '2026-12-01' } },
    { name: 'staff_ledger_site', user: incidentStaffId, organization: incidentOrganizationId, filter: { siteId: incidentSiteCasablancaId } },
    { name: 'wrong_organization_owner', user: incidentOwnerId, organization: incidentOtherOrganizationId, filter: {} },
    { name: 'revoked_actor', user: incidentRevokedId, organization: incidentOrganizationId, filter: {} },
  ];
  for (const check of deniedChecks) {
    const { metrics } = await observeAttempt(
      () => service.payments({ id: check.user }, check.organization, { limit: 25, offset: 0, ...check.filter, view: 'ledger' }),
      () => ['expected denial but call succeeded'],
    );
    const details: string[] = [];
    if (metrics.outcome !== 'failed') details.push(`expected failure, got ${metrics.outcome}`);
    if (metrics.error?.status !== 403 || metrics.error.code !== 'FORBIDDEN') details.push(`expected 403 FORBIDDEN, got ${metrics.error?.status ?? 'none'} ${metrics.error?.code ?? ''}`);
    if (metrics.operations.includes('payments_ledger')) details.push('payments_ledger ran before denial');
    if (metrics.statements <= 0) details.push('request did not reach the database');
    authorization[check.name] = { expected: 'denied', passed: details.length === 0, metrics, details };
    if (details.length > 0) failures.push(`incident.authorization ${check.name}: ${details.join('; ')}`);
  }
  const staffVisible = [incidentSiteCasablancaId];
  for (const [name, filter, query] of [
    ['staff_non_ledger', {}, { limit: 25, offset: 0 }],
    ['staff_non_ledger_site_date', { siteId: incidentSiteCasablancaId, receivedFrom: '2026-12-01' }, { limit: 25, offset: 0, siteId: incidentSiteCasablancaId, receivedFrom: '2026-12-01' }],
  ] as const) {
    const expected = expectedLedgerPage(incidentPayments, filter, 25, 0, staffVisible);
    const { metrics } = await observeAttempt(
      () => service.payments({ id: incidentStaffId }, incidentOrganizationId, query),
      (page) => compareLedgerPage(page, expected),
    );
    const details: string[] = [];
    if (metrics.outcome === 'failed') details.push(`failed: ${metrics.error?.category ?? 'unknown'}`);
    if (metrics.outcome === 'degraded') details.push(...metrics.mismatches);
    if (!metrics.operations.includes('payments_ledger')) details.push('payments_ledger did not run');
    authorization[name] = { expected: 'permitted', passed: details.length === 0, metrics, details };
    if (details.length > 0) failures.push(`incident.authorization ${name}: ${details.join('; ')}`);
  }
  const { metrics: staffSiteDenied } = await observeAttempt(
    () => service.payments({ id: incidentStaffId }, incidentOrganizationId, { limit: 25, offset: 0, siteId: incidentSiteTokyoId }),
    () => ['expected site denial but call succeeded'],
  );
  if (staffSiteDenied.outcome !== 'failed' || staffSiteDenied.error?.status !== 403) {
    failures.push('incident.authorization staff_unassigned_site: expected 403 denial');
  }

  const [crossSite] = await admin<{ period_site: string; collected_site: string; timezone: string }[]>`
    SELECT mp.site_id AS period_site, p.collected_site_id AS collected_site, s.timezone
    FROM app.payments p
    JOIN app.membership_periods mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
    JOIN app.sites s ON s.organization_id = p.organization_id AND s.id = p.collected_site_id
    WHERE p.organization_id = ${incidentOrganizationId}
      AND mp.site_id = ${incidentSiteCasablancaId}
      AND p.collected_site_id = ${incidentSiteTokyoId}
    ORDER BY p.recorded_at DESC LIMIT 1`;
  const frozenAfter = await verifyIncidentFixtureFrozen(admin);
  if (frozenAfter.observed !== frozenAfter.expected) failures.push(`incident fixture moved to ${frozenAfter.observed} rows`);
  if (frozenAfter.mismatches.length > 0) failures.push(...frozenAfter.mismatches.map((mismatch) => `incident fixture frozen after: ${mismatch}`));

  return {
    fixture: { count: incidentPayments.length, frozen_before: frozenBefore, frozen_after: frozenAfter },
    cases,
    pagination: { page_size: 2, pages: paginationPages, ids: paginatedIds, page_flags_correct: pageFlagsCorrect },
    authorization,
    cross_site: {
      legal: crossSite?.period_site === incidentSiteCasablancaId && crossSite.collected_site === incidentSiteTokyoId,
      period_site: crossSite?.period_site ?? null,
      collected_site: crossSite?.collected_site ?? null,
      collection_timezone: crossSite?.timezone ?? null,
    },
    failures,
  };
}

export function anchorDate(anchor: Date, offsetDays: number): string {
  const day = siteLocalDate(anchor, CASABLANCA);
  const [year, month, date] = day.split('-').map(Number) as [number, number, number];
  const moved = new Date(Date.UTC(year, month - 1, date + offsetDays));
  return moved.toISOString().slice(0, 10);
}

type ScalableScenario = {
  name: string;
  user: string;
  organization: string;
  query: {
    limit: number; offset: number; siteId?: string; recordedByAuthUserId?: string;
    receivedFrom?: string; receivedTo?: string; state?: 'paid' | 'unpaid' | 'overdue' | 'exempt' | 'cancelled'; view?: 'ledger';
  };
  visibleSiteIds: readonly string[] | null;
};

export function scalableLedgerScenarios(anchor: Date): ScalableScenario[] {
  const today = anchorDate(anchor, 0);
  const from30 = anchorDate(anchor, -30);
  const from60 = anchorDate(anchor, -60);
  const to10 = anchorDate(anchor, -10);
  return [
    { name: 'ledger.owner.first_page', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.deep_page', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 5_000, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.received_from_only', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, receivedFrom: from30, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.received_to_only', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, receivedTo: to10, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.received_range', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, receivedFrom: from60, receivedTo: to10, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.same_day', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, receivedFrom: today, receivedTo: today, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.future_empty', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, receivedFrom: '2099-01-01', view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.collector_and_date', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, recordedByAuthUserId: customerFixture.atlasManager, receivedFrom: from60, receivedTo: today, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.site_and_date', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, siteId: customerFixture.atlasOne, receivedFrom: from60, receivedTo: today, view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.owner.state.unpaid', user: customerFixture.atlasOwner, organization: customerFixture.atlas, query: { limit: 25, offset: 0, state: 'unpaid', view: 'ledger' }, visibleSiteIds: null },
    { name: 'ledger.manager_site.first_page', user: customerFixture.atlasManager, organization: customerFixture.atlas, query: { limit: 25, offset: 0 }, visibleSiteIds: [customerFixture.atlasOne] },
  ];
}

export async function measureScalableLedger(context: FinancialContext) {
  const { admin, mode } = context;
  const failures: string[] = [];
  const service = ledgerService(context);
  const cases: Record<string, {
    result: Awaited<ReturnType<typeof runMeasuredScenario>>;
    expected_count: number;
    has_more: boolean;
  }> = {};
  const cold: Record<string, { cold_ms: number; outcome: AttemptMetrics['outcome']; statements: number; transactions: number; mismatches: number }> = {};
  for (const scenario of scalableLedgerScenarios(context.anchor)) {
    const expected = await loadLedgerOracle(admin, {
      organizationId: scenario.organization,
      visibleSiteIds: scenario.visibleSiteIds,
      ...scenario.query,
    });
    const result = await runMeasuredScenario(context, {
      name: scenario.name,
      work: () => service.payments({ id: scenario.user }, scenario.organization, scenario.query),
      validate: (value) => compareLedgerPage(value, expected),
      failures,
    });
    cases[scenario.name] = { result, expected_count: expected.items.length, has_more: expected.hasMore };
    if (scenario.name === 'ledger.owner.received_from_only' || scenario.name === 'ledger.owner.received_range' || scenario.name === 'ledger.owner.first_page') {
      const fresh = context.freshDatabase();
      try {
        const freshService = ledgerService(context, fresh);
        const { metrics } = await observeAttempt(
          () => freshService.payments({ id: scenario.user }, scenario.organization, scenario.query),
          (value) => compareLedgerPage(value, expected),
        );
        cold[scenario.name] = {
          cold_ms: metrics.latency_ms,
          outcome: metrics.outcome,
          statements: metrics.statements,
          transactions: metrics.transactions,
          mismatches: metrics.mismatch_count,
        };
        if (metrics.outcome !== 'correct') failures.push(`${scenario.name} cold: ${metrics.outcome}`);
      } finally {
        await fresh.onModuleDestroy();
      }
    }
    if (mode === 'acceptance' && failures.length > 0) break;
  }
  return { cases, cold, failures };
}

const dashboardRollout = new RbacRolloutState([
  'payments.summary.read', 'memberships.read', 'members.read', 'plans.read', 'periods.read',
] as PermissionKey[]);
const contextRollout = new RbacRolloutState(['payments.read', 'periods.read'] as PermissionKey[]);
const rifOwnerId = deterministicId('perf-dashboard:rif-owner');

function digest(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex').slice(0, 16);
}

type DashboardAttempt = { sections: object[]; digest: string };
type ContextAttempt = { organizations: { id: string }[]; digest: string };

function validateDashboardResult(
  value: DashboardAttempt,
  expectedDigest: string | null,
  summaryOracle: Awaited<ReturnType<typeof loadSummaryOracle>>,
): string[] {
  const mismatches: string[] = [];
  const merged = Object.assign({}, ...value.sections) as Record<string, unknown>;
  const keys = value.sections.flatMap((section) => Object.keys(section));
  if (keys.join() !== 'upcoming,expired,summary') mismatches.push(`dashboard sections expected upcoming,expired,summary got ${keys.join()}`);
  if (merged.upcoming == null) mismatches.push('dashboard upcoming null');
  if (merged.expired == null) mismatches.push('dashboard expired null');
  if (merged.summary == null) mismatches.push('dashboard summary null');
  if (expectedDigest !== null && value.digest !== expectedDigest) mismatches.push('dashboard digest differs from validated reference');
  if (merged.summary != null) {
    mismatches.push(...compareSummary(merged.summary as Parameters<typeof compareSummary>[0], summaryOracle));
  }
  return mismatches;
}

function validateContextResult(value: ContextAttempt, organizationId: string, referenceDigest: string | null): string[] {
  const mismatches: string[] = [];
  if (!value.organizations.some((organization) => organization.id === organizationId)) mismatches.push('context missing selected organization');
  if (value.organizations.some((organization) => organization.id === customerFixture.atlas)) mismatches.push('context leaks primary-tenant organization');
  if (referenceDigest !== null && value.digest !== referenceDigest) mismatches.push('context digest differs from validated reference');
  return mismatches;
}

export async function measureMixedConcurrency(context: FinancialContext) {
  const { admin, database, scale, mode, statistics } = context;
  const failures: string[] = [];
  const financial = ledgerService(context);
  const gate = new CredentialGateService(database);
  const deadlines = new MembershipDeadlinesService(database, dashboardRollout, gate);
  const dashboard = new DashboardOverviewService(gate, dashboardRollout, deadlines, financial);
  const me = new MeService(gate, contextRollout);
  const incidentOracle = expectedLedgerPage(incidentPayments, incidentFilterCases.lower_dec1, 25, 0);
  const scalableQuery = {
    limit: 25, offset: 0, receivedFrom: anchorDate(context.anchor, -60), receivedTo: anchorDate(context.anchor, -10), view: 'ledger' as const,
  };
  const scalableOracle = await loadLedgerOracle(admin, {
    organizationId: customerFixture.atlas, visibleSiteIds: null, ...scalableQuery,
  });
  const summaryOracle = await loadSummaryOracle(admin, customerFixture.rif, null);

  const runLedgerIncident = () => observeAttempt(
    () => financial.payments({ id: incidentOwnerId }, incidentOrganizationId, {
      limit: 25, offset: 0, receivedFrom: '2026-12-01', view: 'ledger',
    }),
    (value) => compareLedgerPage(value, incidentOracle),
  );
  const runLedgerScalable = () => observeAttempt(
    () => financial.payments({ id: customerFixture.atlasOwner }, customerFixture.atlas, scalableQuery),
    (value) => compareLedgerPage(value, scalableOracle),
  );
  const runDashboardAttempt = (referenceDigest: string | null) => observeAttempt<DashboardAttempt>(
    async () => {
      const captured: object[] = [];
      await dashboard.read(
        { id: rifOwnerId }, customerFixture.rif, '/dashboard-overview', new AbortController().signal,
        () => undefined,
        async (section) => { captured.push(section); },
      );
      return { sections: captured, digest: digest(captured) };
    },
    (value) => validateDashboardResult(value, referenceDigest, summaryOracle),
  );
  const runContextAttempt = (referenceDigest: string | null) => observeAttempt<ContextAttempt>(
    async () => {
      const context = await me.getContext({ id: rifOwnerId });
      return { organizations: context.organizations.map((organization) => ({ id: organization.id })), digest: digest(context) };
    },
    (value) => validateContextResult(value, customerFixture.rif, referenceDigest),
  );

  const referenceDashboard = await runDashboardAttempt(null);
  let dashboardReference: string | null = null;
  if (referenceDashboard.metrics.outcome === 'correct' && referenceDashboard.value) {
    dashboardReference = referenceDashboard.value.digest;
  } else {
    failures.push(`mixed.dashboard.rif_owner warmup failed: ${referenceDashboard.metrics.outcome}`);
  }
  const referenceContext = await runContextAttempt(null);
  let contextReference: string | null = null;
  if (referenceContext.metrics.outcome === 'correct' && referenceContext.value) {
    contextReference = referenceContext.value.digest;
  } else {
    failures.push(`mixed.context.rif_owner warmup failed: ${referenceContext.metrics.outcome}`);
  }

  // Alternate ledger and non-ledger requests so even two-request rounds exercise a mixed workload.
  const ops: (MixedRoute & { run: () => Promise<{ metrics: AttemptMetrics }> })[] = [
    { name: 'ledger.incident_owner.received_from', family: 'ledger', run: runLedgerIncident },
    { name: 'dashboard.rif_owner', family: 'dashboard', run: () => runDashboardAttempt(dashboardReference) },
    { name: 'ledger.scalable_owner.received_range', family: 'ledger', run: runLedgerScalable },
    { name: 'context.rif_owner', family: 'context', run: () => runContextAttempt(contextReference) },
  ];

  for (const operation of ops) {
    for (let run = 0; run < scale.warmupRuns; run += 1) {
      const { metrics } = await operation.run();
      if (metrics.outcome !== 'correct') {
        failures.push(`mixed ${operation.name} warmup ${metrics.outcome}`);
        break;
      }
    }
  }
  const before = statistics ? await statementSnapshot(admin) : undefined;
  const dbBefore = await databaseSnapshot(admin);
  const grouped: Record<string, AttemptMetrics[]> = {};
  const roundDurations: number[] = [];
  const overlapRoundsByRoute = new Map<string, number>();
  for (let round = 0; round < scale.warmRuns; round += 1) {
    const started = performance.now();
    const active: ActiveMixedOperations = new Map();
    const overlapped = new Set<string>();
    const requests = Array.from({ length: scale.concurrency }, async (_, index) => {
      const operation = ops[(round * scale.concurrency + index) % ops.length]!;
      const { metrics } = await mixedAttemptStore.run(
        { route: operation, active, overlapped }, operation.run,
      );
      return { name: operation.name, metrics };
    });
    const settled = await Promise.all(requests);
    roundDurations.push(performance.now() - started);
    for (const name of overlapped) overlapRoundsByRoute.set(name, (overlapRoundsByRoute.get(name) ?? 0) + 1);
    for (const { name, metrics } of settled) {
      (grouped[name] ??= []).push(metrics);
      if (metrics.outcome === 'failed') {
        failures.push(`mixed ${name}: failed (${metrics.error?.category ?? 'unknown'}${metrics.error?.sqlstate ? ` ${metrics.error.sqlstate}` : ''})`);
      } else if (metrics.outcome === 'degraded') {
        failures.push(mismatchFailure(`mixed ${name}`, metrics.mismatches));
      }
    }
    if (mode === 'acceptance' && failures.length > 0) break;
  }
  const after = statistics ? await statementSnapshot(admin) : undefined;
  const dbAfter = await databaseSnapshot(admin);
  const totalAttempts = Object.values(grouped).reduce((sum, entries) => sum + entries.length, 0);
  const measuredSeconds = roundDurations.reduce((sum, value) => sum + value, 0) / 1000;
  const operations: Record<string, ReturnType<typeof summarizeAttempts>> = {};
  for (const [name, attempts] of Object.entries(grouped)) {
    operations[name] = summarizeAttempts(attempts, measuredSeconds);
  }
  const allAttempts = Object.values(grouped).flat();
  const unmeasuredRoutes = ops.filter(({ name }) => !grouped[name]?.length).map(({ name }) => name);
  const routesWithoutOverlap = scale.concurrency === 1 ? [] : ops
    .filter(({ name }) => !overlapRoundsByRoute.has(name)).map(({ name }) => name);
  if (unmeasuredRoutes.length > 0) failures.push(`mixed missing measured routes: ${unmeasuredRoutes.join(', ')}`);
  if (routesWithoutOverlap.length > 0) {
    failures.push(`mixed routes without overlapping database operations between ledger and non-ledger: ${routesWithoutOverlap.join(', ')}`);
  }
  const drainedRows = await admin<{ active: number }[]>`
    SELECT count(*)::int AS active FROM pg_stat_activity
    WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND state <> 'idle'`;
  const activeAfterDrain = drainedRows[0]?.active ?? -1;
  if (activeAfterDrain !== 0) failures.push(`mixed queue did not drain: ${activeAfterDrain} active runtime backends`);

  const recoveryAttempts: AttemptMetrics[] = [];
  const recoveryByOperation: Record<string, ReturnType<typeof summarizeAttempts>> = {};
  for (const operation of ops) {
    const attempts: AttemptMetrics[] = [];
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const { metrics } = await operation.run();
      attempts.push(metrics);
      recoveryAttempts.push(metrics);
      if (metrics.outcome !== 'correct') {
        failures.push(`mixed recovery ${operation.name}: ${metrics.outcome}${metrics.error?.category ? ` (${metrics.error.category})` : ''}`);
        if (mode === 'acceptance') break;
      }
    }
    recoveryByOperation[operation.name] = summarizeAttempts(attempts);
  }
  return {
    rounds: roundDurations.length,
    configured_rounds: scale.warmRuns,
    concurrency: scale.concurrency,
    coverage: {
      workload: scale.concurrency === 1 ? 'serial_characterization' : 'mixed_concurrency',
      unmeasured_routes: unmeasuredRoutes,
      routes_without_ledger_non_ledger_overlap: routesWithoutOverlap,
      ledger_non_ledger_overlap_rounds_by_route: Object.fromEntries(
        ops.map(({ name }) => [name, overlapRoundsByRoute.get(name) ?? 0]),
      ),
    },
    operations,
    attempts: allAttempts.length,
    completed_correctly: allAttempts.filter((entry) => entry.outcome === 'correct').length,
    failed: allAttempts.filter((entry) => entry.outcome === 'failed').length,
    degraded: allAttempts.filter((entry) => entry.outcome === 'degraded').length,
    batch_round: summary(roundDurations),
    throughput: {
      attempted_per_s: measuredSeconds > 0 ? roundMs(allAttempts.length / measuredSeconds) : null,
      completed_correctly_per_s: measuredSeconds > 0
        ? roundMs(allAttempts.filter((entry) => entry.outcome === 'correct').length / measuredSeconds) : null,
    },
    database: before && after ? statementDelta(before, after, Math.max(totalAttempts, 1)) : null,
    database_activity: databaseDelta(dbBefore, dbAfter),
    queue_drained: { active_runtime_backends: activeAfterDrain },
    recovery: {
      active_runtime_backends_before_recovery: activeAfterDrain,
      attempts: recoveryAttempts.length,
      failures: recoveryAttempts.filter((entry) => entry.outcome !== 'correct').length,
      overall: summarizeAttempts(recoveryAttempts),
      by_operation: recoveryByOperation,
    },
    failures,
  };
}

type WaitSample = { wait_event_type: string; wait_event: string; state: string; query_has_payments: boolean; elapsed_ms: number };

async function pollRuntimeWait(admin: Admin, timeoutMs = 2_000): Promise<{ pid: number | null; samples: WaitSample[] }> {
  const deadline = performance.now() + timeoutMs;
  const samples: WaitSample[] = [];
  let pid: number | null = null;
  while (performance.now() < deadline) {
    const rows = await admin<{ pid: number; wait_event_type: string | null; wait_event: string | null; state: string; query: string; elapsed_ms: number }[]>`
      SELECT pid, wait_event_type, wait_event, state, query,
        extract(epoch FROM (now() - query_start)) * 1000 AS elapsed_ms
      FROM pg_stat_activity
      WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND state <> 'idle'
      ORDER BY query_start NULLS LAST`;
    for (const row of rows) {
      if (!row.wait_event_type || !row.wait_event) continue;
      const sample: WaitSample = {
        wait_event_type: row.wait_event_type,
        wait_event: row.wait_event,
        state: row.state,
        query_has_payments: /payments/i.test(row.query),
        elapsed_ms: roundMs(Number(row.elapsed_ms)),
      };
      const key = `${sample.wait_event_type}:${sample.wait_event}:${sample.state}`;
      if (!samples.some((entry) => `${entry.wait_event_type}:${entry.wait_event}:${entry.state}` === key)) samples.push(sample);
      if (row.wait_event_type === 'Lock' && sample.query_has_payments) pid = row.pid;
    }
    if (samples.some((sample) => sample.wait_event_type === 'Lock' && sample.query_has_payments)) return { pid, samples };
    await delay(5);
  }
  return { pid, samples };
}

async function waitUntilLocked(observer: Admin, timeoutMs = 2_000): Promise<number | null> {
  const deadline = performance.now() + timeoutMs;
  while (performance.now() < deadline) {
    const [row] = await observer<{ pid: number }[]>`
      SELECT pid FROM pg_stat_activity
      WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND state = 'active'
        AND wait_event_type = 'Lock' AND query ~* 'payments'
      ORDER BY query_start LIMIT 1`;
    if (row) return row.pid;
    await delay(5);
  }
  return null;
}

async function activeRuntimeQueries(admin: Admin): Promise<number> {
  const [row] = await admin<{ active: number }[]>`
    SELECT count(*)::int AS active FROM pg_stat_activity
    WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND state <> 'idle'`;
  return row?.active ?? -1;
}

export async function measureLedgerRecovery(context: FinancialContext) {
  const { admin, observer } = context;
  const service = ledgerService(context);
  const failures: string[] = [];
  const expected = expectedLedgerPage(incidentPayments, incidentFilterCases.lower_dec1, 25, 0);
  const hostDuringBlock = { before: hostDetails(), after: null as ReturnType<typeof hostDetails> | null };

  const blockedAcquired = deferred<void>();
  let holderFailure: unknown = null;
  const holder = observer.begin(async (sql) => {
    await sql`LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE`;
    blockedAcquired.resolve();
    await sql`SELECT pg_sleep(0.3)`;
  }).catch((error) => {
    holderFailure = error;
    blockedAcquired.resolve();
  });
  await blockedAcquired.promise;
  let wait: { pid: number | null; samples: WaitSample[] } = { pid: null, samples: [] };
  let blockedMetrics: AttemptMetrics | null = null;
  let blockedSettled: number | null = null;
  if (holderFailure) {
    failures.push(`recovery.blocked_delay: lock holder failed (${holderFailure instanceof Error ? holderFailure.name : 'unknown'})`);
    await holder;
    hostDuringBlock.after = hostDetails();
  } else {
    const blockedCall = observeAttempt(
      () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 25, offset: 0, receivedFrom: '2026-12-01', view: 'ledger' }),
      (value) => compareLedgerPage(value, expected),
    );
    try {
      wait = await pollRuntimeWait(admin);
      blockedMetrics = (await blockedCall).metrics;
    } finally {
      await holder;
      hostDuringBlock.after = hostDetails();
    }
    if (blockedMetrics?.outcome !== 'correct') failures.push(`recovery.blocked_delay: ${blockedMetrics?.outcome ?? 'not-run'}`);
    if (!wait.samples.some((sample) => sample.wait_event_type === 'Lock' && sample.query_has_payments)) {
      failures.push('recovery.blocked_delay: no ledger Lock wait event observed');
    }
    blockedSettled = await activeRuntimeQueries(admin);
    if (blockedSettled !== 0) failures.push(`recovery.blocked_delay: ${blockedSettled} active runtime queries after settle`);
  }

  const afterBlocked = await observeAttempt(
    () => service.payments({ id: incidentOtherOwnerId }, incidentOtherOrganizationId, {
      limit: 25, offset: 0, receivedFrom: '2026-02-15', receivedTo: '2026-02-15', view: 'ledger',
    }),
    (value) => compareLedgerPage(value, expectedLedgerPage(ramadanPayments, ramadanFilterCases.feb_transition_day, 25, 0)),
  );
  if (afterBlocked.metrics.outcome !== 'correct') failures.push('recovery.blocked_delay: follow-up request failed');
  const recoveryByOtherTenant = await observeAttempt(
    () => service.payments({ id: incidentOtherOwnerId }, incidentOtherOrganizationId, { limit: 25, offset: 0 }),
    (value) => {
      if (!Array.isArray(value.items) || value.items.length !== 12) return [`expected 12 other-tenant receipts got ${Array.isArray(value.items) ? value.items.length : 'invalid'}`];
      return value.items.some((item) => item.organizationId !== incidentOtherOrganizationId) ? ['foreign row in other-tenant response'] : [];
    },
  );
  if (recoveryByOtherTenant.metrics.outcome !== 'correct') failures.push('recovery.blocked_delay: other-tenant follow-up incorrect');

  const cancelAcquired = deferred<void>();
  const releaseCancelHolder = deferred<void>();
  let cancelHolderFailure: unknown = null;
  const cancelHolder = observer.begin(async (sql) => {
    await sql`LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE`;
    cancelAcquired.resolve();
    await releaseCancelHolder.promise;
  }).catch((error) => {
    cancelHolderFailure = error;
    cancelAcquired.resolve();
  });
  await cancelAcquired.promise;
  let cancelSqlstate: string | null = null;
  let cancelledMetrics: AttemptMetrics | null = null;
  let postCancelSettled: number | null = null;
  if (cancelHolderFailure) {
    failures.push(`recovery.cancellation: lock holder failed (${cancelHolderFailure instanceof Error ? cancelHolderFailure.name : 'unknown'})`);
    releaseCancelHolder.resolve();
    await cancelHolder;
  } else {
    const cancelCall = observeAttempt(
      () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 25, offset: 0, receivedFrom: '2026-12-01', view: 'ledger' }),
      (value) => compareLedgerPage(value, expected),
    );
    try {
      const cancelPid = await waitUntilLocked(admin);
      if (cancelPid !== null) {
        const [cancelled] = await admin<{ cancelled: boolean }[]>`SELECT pg_cancel_backend(${cancelPid}) AS cancelled`;
        if (!cancelled?.cancelled) {
          failures.push('recovery.cancellation: pg_cancel_backend returned false');
          releaseCancelHolder.resolve();
        }
      } else {
        failures.push('recovery.cancellation: waiting runtime backend not found');
        releaseCancelHolder.resolve();
      }
      const outcome = await Promise.race([
        cancelCall.then((result) => ({ settled: true as const, result })),
        delay(2_000).then(() => ({ settled: false as const })),
      ]);
      if (!outcome.settled) {
        failures.push('recovery.cancellation: cancellation did not settle within 2 s');
        releaseCancelHolder.resolve();
      }
      const cancelled = outcome.settled ? outcome.result : await cancelCall;
      cancelledMetrics = cancelled.metrics;
      cancelSqlstate = cancelled.metrics.error?.sqlstate ?? null;
    } finally {
      releaseCancelHolder.resolve();
      await cancelHolder;
    }
    if (cancelledMetrics.outcome !== 'failed' || cancelSqlstate !== '57014'
      || cancelledMetrics.error?.category !== 'user_cancellation') {
      failures.push(`recovery.cancellation: expected user_cancellation (57014), got ${cancelledMetrics.error?.category ?? cancelledMetrics.outcome} (${cancelSqlstate ?? 'no SQLSTATE'})`);
    }
    postCancelSettled = await activeRuntimeQueries(admin);
    if (postCancelSettled !== 0) failures.push(`recovery.cancellation: ${postCancelSettled} active runtime queries after settle`);
  }
  const afterCancel = await observeAttempt(
    () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 25, offset: 0, receivedFrom: '2026-12-01', view: 'ledger' }),
    (value) => compareLedgerPage(value, expected),
  );
  if (afterCancel.metrics.outcome !== 'correct') failures.push('recovery.cancellation: follow-up ledger request failed');

  let timeoutSqlstate: string | null = null;
  let timeoutError: ErrorClassification | null = null;
  try {
    await databaseWithTimeout(context);
  } catch (error) {
    timeoutError = classifyAttemptError(error, newProbe());
    timeoutSqlstate = timeoutError.sqlstate ?? null;
  }
  if (timeoutSqlstate !== '57014' || timeoutError?.category !== 'statement_timeout') {
    failures.push(`recovery.statement_timeout: expected statement_timeout (57014), got ${timeoutError?.category ?? 'no error'} (${timeoutSqlstate ?? 'no SQLSTATE'})`);
  }
  const afterTimeout = await observeAttempt(
    () => service.payments({ id: incidentOwnerId }, incidentOrganizationId, { limit: 25, offset: 0, receivedFrom: '2026-12-01', view: 'ledger' }),
    (value) => compareLedgerPage(value, expected),
  );
  if (afterTimeout.metrics.outcome !== 'correct') failures.push('recovery.statement_timeout: follow-up ledger request failed');

  return {
    historical_outage_reproduced: false,
    injected_delay: {
      method: 'deterministic ACCESS EXCLUSIVE table lock held for 300 ms on disposable PostgreSQL',
      wait_samples: wait.samples,
      ledger: blockedMetrics,
      active_runtime_backends_after_settle: blockedSettled,
      host: hostDuringBlock,
    },
    follow_up: {
      other_tenant_ledger: recoveryByOtherTenant.metrics,
      other_tenant_after_blocked: afterBlocked.metrics,
    },
    cancellation: {
      sqlstate: cancelSqlstate,
      error: cancelledMetrics?.error ?? null,
      latency_ms: cancelledMetrics?.latency_ms ?? null,
      active_runtime_backends_after_settle: postCancelSettled,
      follow_up: afterCancel.metrics,
    },
    statement_timeout: {
      sqlstate: timeoutSqlstate,
      error: timeoutError,
      follow_up: afterTimeout.metrics,
    },
    failures,
  };
}

async function databaseWithTimeout(context: FinancialContext) {
  const { database } = context;
  await database.withIdentity(incidentOwnerId, async (tx) => {
    await tx.execute(sql`SET LOCAL statement_timeout = '50ms'`);
    await tx.execute(sql`SELECT pg_sleep(0.2)`);
  });
}

type JsonPlanNode = {
  'Node Type'?: string;
  'Relation Name'?: string;
  'Index Name'?: string;
  'Actual Rows'?: number;
  'Plan Rows'?: number;
  'Actual Total Time'?: number;
  'Actual Startup Time'?: number;
  'Shared Hit Blocks'?: number;
  'Shared Read Blocks'?: number;
  'Temp Read Blocks'?: number;
  'Temp Written Blocks'?: number;
  'Actual Loops'?: number;
  'Rows Removed by Filter'?: number;
  'Rows Removed by Index Recheck'?: number;
  Plans?: JsonPlanNode[];
};

type ExplainJson = {
  Plan?: JsonPlanNode;
  'Planning Time'?: number;
  'Execution Time'?: number;
  Settings?: Record<string, unknown>;
  Planning?: Record<string, unknown>;
};

function summarizePlanNode(node: JsonPlanNode, depth = 0): Record<string, unknown> {
  const summarized: Record<string, unknown> = {
    node_type: node['Node Type'] ?? 'unknown',
  };
  const optional: [string, keyof JsonPlanNode][] = [
    ['relation_name', 'Relation Name'], ['index_name', 'Index Name'],
    ['actual_rows', 'Actual Rows'], ['plan_rows', 'Plan Rows'],
    ['actual_total_ms', 'Actual Total Time'], ['actual_startup_ms', 'Actual Startup Time'],
    ['loops', 'Actual Loops'], ['shared_hit_blocks', 'Shared Hit Blocks'],
    ['shared_read_blocks', 'Shared Read Blocks'], ['temp_read_blocks', 'Temp Read Blocks'],
    ['temp_written_blocks', 'Temp Written Blocks'], ['rows_removed_by_filter', 'Rows Removed by Filter'],
    ['rows_removed_by_recheck', 'Rows Removed by Index Recheck'],
  ];
  for (const [key, source] of optional) {
    const value = node[source];
    if (typeof value === 'number') summarized[key] = key === 'actual_total_ms' || key === 'actual_startup_ms' ? roundMs(value) : value;
  }
  if (depth < 4 && Array.isArray(node.Plans)) {
    summarized.plans = node.Plans.slice(0, 8).map((child) => summarizePlanNode(child, depth + 1));
  }
  return summarized;
}

function parseExplainJson(value: unknown): ExplainJson {
  if (value === undefined || value === null) throw new Error('Missing EXPLAIN JSON plan');
  if (typeof value === 'string') {
    const parsed: unknown = JSON.parse(value);
    if (Array.isArray(parsed)) return parsed[0] as ExplainJson;
    return parsed as ExplainJson;
  }
  if (Array.isArray(value)) return value[0] as ExplainJson;
  return value as ExplainJson;
}

export async function explainLedgerPlans(context: FinancialContext) {
  const { admin, database } = context;
  await admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
  const results: Record<string, unknown> = {};
  const fixtures: { name: string; user: string; run: (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) => Promise<unknown> }[] = [
    {
      name: 'incident.owner.received_from',
      user: incidentOwnerId,
      run: (tx) => tx.execute(sql`
        EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)
        SELECT p.id, p.membership_period_id, p.amount_minor::text, p.received_at, p.recorded_at,
          p.recorded_by_auth_user_id, p.collected_site_id, mp.site_id, mp.customer_id, mp.membership_id
        FROM app.payments p
        JOIN app.membership_periods mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
        JOIN app.sites collection_site ON collection_site.organization_id = p.organization_id AND collection_site.id = p.collected_site_id
        WHERE p.organization_id = ${incidentOrganizationId}
          AND (p.received_at AT TIME ZONE collection_site.timezone)::date >= ${'2026-12-01'}::date
        ORDER BY p.recorded_at DESC, p.id DESC
        LIMIT 26`),
    },
    {
      name: 'incident.owner.site_and_date',
      user: incidentOwnerId,
      run: (tx) => tx.execute(sql`
        EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)
        SELECT p.id, p.membership_period_id, p.amount_minor::text, p.received_at, p.recorded_at,
          p.recorded_by_auth_user_id, p.collected_site_id, mp.site_id, mp.customer_id, mp.membership_id
        FROM app.payments p
        JOIN app.membership_periods mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
        JOIN app.sites collection_site ON collection_site.organization_id = p.organization_id AND collection_site.id = p.collected_site_id
        WHERE p.organization_id = ${incidentOrganizationId}
          AND mp.site_id = ${incidentSiteCasablancaId}
          AND (p.received_at AT TIME ZONE collection_site.timezone)::date >= ${'2026-12-01'}::date
        ORDER BY p.recorded_at DESC, p.id DESC
        LIMIT 26`),
    },
    {
      name: 'scalable.owner.received_range',
      user: customerFixture.atlasOwner,
      run: (tx) => tx.execute(sql`
        EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON)
        SELECT p.id, p.membership_period_id, p.amount_minor::text, p.received_at, p.recorded_at,
          p.recorded_by_auth_user_id, p.collected_site_id, mp.site_id, mp.customer_id, mp.membership_id
        FROM app.payments p
        JOIN app.membership_periods mp ON mp.organization_id = p.organization_id AND mp.id = p.membership_period_id
        JOIN app.sites collection_site ON collection_site.organization_id = p.organization_id AND collection_site.id = p.collected_site_id
        WHERE p.organization_id = ${customerFixture.atlas}
          AND (p.received_at AT TIME ZONE collection_site.timezone)::date >= ${anchorDate(context.anchor, -60)}::date
          AND (p.received_at AT TIME ZONE collection_site.timezone)::date <= ${anchorDate(context.anchor, -10)}::date
        ORDER BY p.recorded_at DESC, p.id DESC
        LIMIT 26`),
    },
  ];
  for (const fixture of fixtures) {
    const raw = await database.withIdentity(fixture.user, async (tx) => fixture.run(tx));
    const row = Array.isArray(raw) ? raw[0] as Record<string, unknown> | undefined : undefined;
    const planValue = row?.['QUERY PLAN'] ?? row?.['query plan'] ?? (row ? Object.values(row)[0] : undefined);
    const plan = parseExplainJson(planValue);
    const settings = plan.Settings && typeof plan.Settings === 'object'
      ? Object.fromEntries(Object.entries(plan.Settings).filter(([key, value]) =>
        /^[a-z_]+$/.test(key) && (typeof value === 'string' || typeof value === 'number' || typeof value === 'boolean')).slice(0, 40))
      : {};
    const planning = plan['Planning Time'] === undefined ? null : roundMs(plan['Planning Time']);
    const execution = plan['Execution Time'] === undefined ? null : roundMs(plan['Execution Time']);
    results[fixture.name] = {
      planning_ms: planning,
      execution_ms: execution,
      planning_share_pct: planning !== null && execution !== null && planning + execution > 0
        ? roundMs((planning / (planning + execution)) * 100) : null,
      execution_share_pct: planning !== null && execution !== null && planning + execution > 0
        ? roundMs((execution / (planning + execution)) * 100) : null,
      dominant_cost: planning === null || execution === null ? null : planning > execution ? 'high_planning' : 'slow_execution',
      settings,
      plan: plan.Plan ? summarizePlanNode(plan.Plan) : null,
      blocked: false,
    };
  }
  return results;
}
