import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { classifyCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import { isCustomerPermissionEffective, resolveScopeWithWorkspace } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { localStatementTimeoutSql } from '../database/read-budget.js';
import {
  deadlineMemberPermission,
  deadlinePermission,
  MembershipDeadlinesService,
} from '../membership-deadlines/membership-deadlines.service.js';
import { visibleMembershipEntrySummary } from '../me/me.service.js';
import { cashSummaryPermission, FinancialReadService } from '../payments/financial-read.service.js';
import { platformAdminEligibility } from '../platform-admin/platform-admin.service.js';
import { isDatabaseTimeout, recordRequestMetric, runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

const deadlinePage = { limit: 6, offset: 0 };

export const DASHBOARD_REQUEST_BUDGET_MS = 8_000;
const DASHBOARD_CLEANUP_RESERVE_MS = 1_000;

type DashboardSection = 'dashboard_upcoming' | 'dashboard_expired' | 'dashboard_cash_summary';
type SectionTimeoutState = { effectiveMs: number | undefined };

const identityStatementTimeoutMs = 5_000;

export type DashboardEntryRoute = 'start' | 'admin' | 'choose' | 'no-access';
type DashboardEntry = { organizationId: string } | { route: DashboardEntryRoute };
type DashboardEntryRow = {
  platformAdmin: boolean;
  organizationCount: number;
  first: { id: string; status: string; role: string | null } | null;
};
type DashboardEntryProjection = {
  platformAdmin: boolean;
  memberships: {
    organizationCount: number;
    first: { id: string; status: string; role: string | null } | null;
  } | null;
};

export type DeadlineReadStrategy = 'sequential' | 'pipelined' | 'paired';

const activeDeadlineReadStrategy: DeadlineReadStrategy = 'sequential';

const sectionStatementTimeoutMs: Record<DashboardSection, number> = {
  dashboard_upcoming: 2_000,
  dashboard_expired: 2_000,
  dashboard_cash_summary: 5_000,
};

@Injectable()
export class DashboardOverviewService {
  deadlineReads: DeadlineReadStrategy = activeDeadlineReadStrategy;

  constructor(
    private readonly credentialGate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState,
    private readonly deadlines: MembershipDeadlinesService,
    private readonly financial: FinancialReadService,
  ) {}

  async read(
    user: AuthenticatedUser,
    organization: unknown,
    requestUrl: string,
    signal: AbortSignal,
    start: () => void,
    write: (section: object) => Promise<void>,
    requestDeadline = performance.now() + DASHBOARD_REQUEST_BUDGET_MS,
  ) {
    const delivery = orderedDelivery(write);
    const deadline = requestDeadline - DASHBOARD_CLEANUP_RESERVE_MS;
    const finalSection = await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const requested = requestedOrganization(organization, requestUrl);
      const initialTimeoutMs = await boundStatementTimeout(tx, signal, deadline, identityStatementTimeoutMs, identityStatementTimeoutMs);
      const entry: DashboardEntry = requested === null
        ? await resolveDashboardEntry(tx, user, this.rbacRollout)
        : { organizationId: requested };
      if ('route' in entry) {
        signal.throwIfAborted();
        start();
        return { route: entry.route };
      }
      const { scope, workspace } = await resolveScopeWithWorkspace(tx, user, entry.organizationId, this.rbacRollout);
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);
      if (!workspace) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');

      signal.throwIfAborted();
      start();
      delivery.push({ workspace });
      const timeout: SectionTimeoutState = { effectiveMs: initialTimeoutMs };
      if (canReadDeadlines) {
        const readPreview = (section: DatabaseTransaction, view: 'upcoming' | 'expired') =>
          this.deadlines.readPreviewPage(section, scope, { view }, deadlinePage);
        const deliverUpcoming = (upcoming: Awaited<ReturnType<MembershipDeadlinesService['readPreviewPage']>> | null) =>
          delivery.push({ upcoming });
        const expired = this.deadlineReads === 'paired'
          ? await readPairedDeadlineSections(
            tx, signal, deadline, timeout,
            (section) => this.deadlines.readDashboardPreviews(section, scope),
            readPreview,
            deliverUpcoming,
          )
          : await (this.deadlineReads === 'pipelined' ? readPipelinedDeadlineSections : readDeadlineSections)(
            tx, signal, deadline, timeout,
            readPreview,
            deliverUpcoming,
          );
        if (!canReadCash) return { expired: expired ?? null };
        delivery.push({ expired: expired ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(tx, signal, deadline, timeout, 'dashboard_cash_summary', (section, beforeExpensiveRead) => this.financial.readDashboardCashSummary(section, scope, beforeExpensiveRead));
        return { summary: summary ?? null };
      }
    }, {
      acquisitionTimeoutMs: 2_000,
      statementTimeoutMs: identityStatementTimeoutMs,
      lockTimeoutMs: 2_000,
      signal,
      deadline,
      lane: 'heavy',
    }).catch(async (error: unknown) => {
      await delivery.settle();
      throw error;
    });
    signal.throwIfAborted();
    if (finalSection) delivery.push(finalSection);
    await delivery.done();
  }
}

function requestedOrganization(organization: unknown, requestUrl: string): string | null {
  const { entry } = queryRecord(rawCustomerQuery(requestUrl), ['entry']);
  if (entry === undefined) return organizationHeader(organization);
  if (entry !== 'login' || organization !== undefined) invalidRequest();
  return null;
}

async function resolveDashboardEntry(
  tx: DatabaseTransaction,
  user: AuthenticatedUser,
  rollout: RbacRolloutState,
): Promise<DashboardEntry> {
  const [row] = await runObservedDatabaseTransaction('dashboard_entry', () => tx.execute<DashboardEntryProjection>(sql`
    SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
      ${visibleMembershipEntrySummary(user.id, rollout)} AS memberships
  `));
  if (!row) throw new Error('Missing dashboard entry projection');
  return dashboardEntryDecision({
    platformAdmin: row.platformAdmin === true,
    organizationCount: Number(row.memberships?.organizationCount) || 0,
    first: row.memberships?.first ?? null,
  });
}

export function dashboardEntryDecision(row: DashboardEntryRow): DashboardEntry {
  const organizationCount = Number(row.organizationCount) || 0;
  if (row.platformAdmin === true) return { route: organizationCount > 0 ? 'start' : 'admin' };
  if (organizationCount === 0 || !row.first) return { route: 'no-access' };
  if (organizationCount > 1) return { route: 'choose' };
  if (row.first.role === 'owner' && row.first.status === 'provisioning') return { route: 'start' };
  return { organizationId: row.first.id };
}

export function orderedDelivery(write: (section: object) => Promise<void>) {
  let tail: Promise<void> = Promise.resolve();
  let failure: { error: unknown } | undefined;
  return {
    push(section: object) {
      tail = tail.then(async () => {
        if (failure) return;
        try {
          await write(section);
        } catch (error) {
          failure = { error };
        }
      });
    },
    async settle() {
      await tail;
    },
    async done() {
      await tail;
      if (failure) throw failure.error;
    },
  };
}

class DashboardBudgetExhausted extends Error {
  readonly code = 'ETIMEDOUT';

  constructor() {
    super('Dashboard request budget exhausted');
  }
}

function degradedSectionMetric(error: unknown, signal: AbortSignal) {
  if (error instanceof DashboardBudgetExhausted) return 'dashboard_sections_skipped';
  if (isDatabaseTimeout(error)) return 'dashboard_section_timeouts';
  if (signal.aborted && error === signal.reason) return 'dashboard_sections_cancelled';
  return 'dashboard_section_failures';
}

async function boundStatementTimeout(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  ceilingMs: number,
  configuredMs: number | undefined,
  reuse: 'at-most' | 'exact' = 'at-most',
): Promise<number> {
  signal.throwIfAborted();
  const timeoutMs = Math.min(ceilingMs, Math.floor(deadline - performance.now()));
  if (timeoutMs < 1) throw new DashboardBudgetExhausted();
  if (configuredMs !== undefined && (timeoutMs === configuredMs || (reuse === 'at-most' && configuredMs < timeoutMs))) {
    return configuredMs;
  }
  await runObservedDatabaseTransaction('dashboard_statement_timeout_setup', async () =>
    tx.execute(localStatementTimeoutSql(timeoutMs)),
  );
  signal.throwIfAborted();
  if (Math.floor(deadline - performance.now()) < 1) throw new DashboardBudgetExhausted();
  return timeoutMs;
}

function sectionHasBudget(signal: AbortSignal, deadline: number): boolean {
  signal.throwIfAborted();
  if (Math.floor(deadline - performance.now()) >= 1) return true;
  recordRequestMetric('dashboard_sections_skipped', 1);
  return false;
}

function degradedSection(error: unknown, signal: AbortSignal, timeout: SectionTimeoutState): undefined {
  timeout.effectiveMs = undefined;
  recordRequestMetric(degradedSectionMetric(error, signal), 1);
  signal.throwIfAborted();
  return undefined;
}

async function inSavepoint<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  ceilingMs: number,
  work: (section: DatabaseTransaction, rearm: () => Promise<void>) => Promise<T>,
): Promise<T> {
  const { result, configuredMs } = await tx.transaction(async (section) => {
    let configuredMs = await boundStatementTimeout(section, signal, deadline, ceilingMs, timeout.effectiveMs, 'exact');
    const result = await work(section, async () => {
      configuredMs = await boundStatementTimeout(section, signal, deadline, ceilingMs, configuredMs);
    });
    return { result, configuredMs };
  });
  timeout.effectiveMs = configuredMs;
  return result;
}

async function readSection<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  operation: DashboardSection,
  work: (section: DatabaseTransaction, beforeExpensiveRead: () => Promise<void>) => Promise<T>,
): Promise<T | undefined> {
  if (!sectionHasBudget(signal, deadline)) return undefined;
  try {
    return await runObservedDatabaseTransaction(operation, () =>
      inSavepoint(tx, signal, deadline, timeout, sectionStatementTimeoutMs[operation], work),
    );
  } catch (error) {
    return degradedSection(error, signal, timeout);
  }
}

async function readDeadlineSections<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  read: (section: DatabaseTransaction, view: 'upcoming' | 'expired') => Promise<T>,
  deliverUpcoming: (upcoming: T | null) => void,
): Promise<T | undefined> {
  const readExpiredAlone = () =>
    readSection(tx, signal, deadline, timeout, 'dashboard_expired', (section) => read(section, 'expired'));
  if (!sectionHasBudget(signal, deadline)) {
    deliverUpcoming(null);
    return readExpiredAlone();
  }
  let upcomingDelivered = false;
  let expired: T | undefined;
  try {
    expired = await inSavepoint(tx, signal, deadline, timeout, sectionStatementTimeoutMs.dashboard_upcoming, async (section, rearm) => {
      const upcoming = await runObservedDatabaseTransaction('dashboard_upcoming', () => read(section, 'upcoming'));
      upcomingDelivered = true;
      deliverUpcoming(upcoming);
      if (signal.aborted) return undefined;
      if (Math.floor(deadline - performance.now()) < 1) {
        recordRequestMetric('dashboard_sections_skipped', 1);
        return undefined;
      }
      await rearm();
      return runObservedDatabaseTransaction('dashboard_expired', () => read(section, 'expired'));
    });
  } catch (error) {
    degradedSection(error, signal, timeout);
    if (upcomingDelivered) return undefined;
    deliverUpcoming(null);
    return readExpiredAlone();
  }
  signal.throwIfAborted();
  return expired;
}

const NON_RECOVERABLE_CODES = new Set([
  '57014',
  '55P03',
  '57P01',
  '57P02',
  '57P03',
  '53300',
  '40001',
  '40P01',
  '42501',
  'CONNECT_TIMEOUT',
  'ETIMEDOUT',
  'ECONNREFUSED',
  'ECONNRESET',
  'EPIPE',
  'ENOTFOUND',
  'EMAXCONNSESSION',
]);
const NON_RECOVERABLE_ERROR_NAMES = new Set(['AbortError', 'TimeoutError']);
const SQLSTATE_PATTERN = /^[0-9A-Z]{5}$/;
const ERROR_GRAPH_MAX_DEPTH = 8;
const ERROR_GRAPH_MAX_NODES = 64;

function inspectFailureGraph(error: Error) {
  let fatal = false;
  let databaseSqlState = false;
  const seen = new Set<object>();
  const queue: Array<{ value: unknown; depth: number }> = [{ value: error, depth: 0 }];
  let visited = 0;
  while (queue.length > 0 && visited < ERROR_GRAPH_MAX_NODES) {
    const next = queue.shift();
    if (!next || next.value === null || typeof next.value !== 'object') continue;
    const value = next.value;
    if (seen.has(value)) continue;
    seen.add(value);
    visited += 1;
    const candidate = value as {
      name?: unknown;
      message?: unknown;
      code?: unknown;
      cause?: unknown;
      errors?: unknown;
    };
    if (value instanceof CustomerDomainError || value instanceof CredentialGateReadException) fatal = true;
    if (typeof candidate.name === 'string' && NON_RECOVERABLE_ERROR_NAMES.has(candidate.name)) fatal = true;
    if (candidate.message === 'timeout exceeded when trying to connect') fatal = true;
    if (typeof candidate.code === 'string') {
      const code = candidate.code;
      if (NON_RECOVERABLE_CODES.has(code) || code.startsWith('08')) fatal = true;
      if (SQLSTATE_PATTERN.test(code) && /\d/.test(code)) databaseSqlState = true;
    }
    if (next.depth >= ERROR_GRAPH_MAX_DEPTH) continue;
    if (candidate.cause !== undefined) queue.push({ value: candidate.cause, depth: next.depth + 1 });
    if (Array.isArray(candidate.errors)) {
      for (const nested of candidate.errors) {
        queue.push({ value: nested, depth: next.depth + 1 });
      }
    }
  }
  return { fatal, databaseSqlState };
}

function pairedFailureRecoverable(error: unknown, signal: AbortSignal, deadline: number): boolean {
  if (signal.aborted) return false;
  if (Math.floor(deadline - performance.now()) < 1) return false;
  if (error instanceof DashboardBudgetExhausted) return false;
  if (error instanceof CustomerDomainError || error instanceof CredentialGateReadException) return false;
  if (!(error instanceof Error)) return false;
  if (isDatabaseTimeout(error)) return false;
  const graph = inspectFailureGraph(error);
  if (graph.fatal || !graph.databaseSqlState) return false;
  return classifyCustomerDatabaseError(error) === 'internal';
}

async function readPairedDeadlineSections<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  readPair: (section: DatabaseTransaction) => Promise<{ upcoming: T; expired: T }>,
  read: (section: DatabaseTransaction, view: 'upcoming' | 'expired') => Promise<T>,
  deliverUpcoming: (upcoming: T | null) => void,
): Promise<T | undefined> {
  if (!sectionHasBudget(signal, deadline)) {
    deliverUpcoming(null);
    return readSection(tx, signal, deadline, timeout, 'dashboard_expired', (section) => read(section, 'expired'));
  }
  let pair: { upcoming: T; expired: T };
  try {
    pair = await inSavepoint(
      tx, signal, deadline, timeout, sectionStatementTimeoutMs.dashboard_upcoming,
      (section) => runObservedDatabaseTransaction('dashboard_deadlines_pair', () => readPair(section)),
    );
  } catch (error) {
    timeout.effectiveMs = undefined;
    if (pairedFailureRecoverable(error, signal, deadline)) {
      recordRequestMetric('dashboard_section_recoveries', 1);
      return readDeadlineSections(tx, signal, deadline, timeout, read, deliverUpcoming);
    }
    degradedSection(error, signal, timeout);
    deliverUpcoming(null);
    return undefined;
  }
  deliverUpcoming(pair.upcoming);
  signal.throwIfAborted();
  return pair.expired;
}

async function readPipelinedDeadlineSections<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  read: (section: DatabaseTransaction, view: 'upcoming' | 'expired') => Promise<T>,
  deliverUpcoming: (upcoming: T | null) => void,
): Promise<T | undefined> {
  const readExpiredAlone = () =>
    readSection(tx, signal, deadline, timeout, 'dashboard_expired', (section) => read(section, 'expired'));
  if (!sectionHasBudget(signal, deadline)) {
    deliverUpcoming(null);
    return readExpiredAlone();
  }
  const ceilingMs = Math.min(
    sectionStatementTimeoutMs.dashboard_upcoming,
    Math.floor((deadline - performance.now()) / 2),
  );
  let upcomingDelivered = false;
  let expired: T | undefined;
  try {
    expired = await inSavepoint(tx, signal, deadline, timeout, ceilingMs, async (section) => {
      const upcoming = runObservedDatabaseTransaction('dashboard_upcoming', () => read(section, 'upcoming'));
      const pending = runObservedDatabaseTransaction('dashboard_expired', () => read(section, 'expired'));
      pending.catch(() => undefined);
      try {
        const rows = await upcoming;
        upcomingDelivered = true;
        deliverUpcoming(rows);
      } finally {
        await pending.catch(() => undefined);
      }
      return pending;
    });
  } catch (error) {
    degradedSection(error, signal, timeout);
    if (upcomingDelivered) return undefined;
    deliverUpcoming(null);
    return readExpiredAlone();
  }
  signal.throwIfAborted();
  return expired;
}
