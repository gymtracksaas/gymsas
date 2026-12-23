import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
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

type DashboardSection = 'dashboard_upcoming' | 'dashboard_expired' | 'dashboard_overdue' | 'dashboard_cash_summary';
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

const sectionStatementTimeoutMs: Record<DashboardSection, number> = {
  dashboard_upcoming: 2_000,
  dashboard_expired: 2_000,
  dashboard_overdue: 2_000,
  dashboard_cash_summary: 5_000,
};

@Injectable()
export class DashboardOverviewService {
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
      const { scope, workspace, sectionTimeoutSet } = await resolveScopeWithWorkspace(
        tx, user, entry.organizationId, this.rbacRollout, sectionStatementTimeoutMs.dashboard_upcoming,
      );
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);
      const canReadPeriods = isCustomerPermissionEffective(
        scope, { resource: 'memberships', permission: 'periods.read' }, this.rbacRollout,
      );
      const showOverdue = canReadDeadlines && canReadPeriods;
      if (!workspace) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');

      signal.throwIfAborted();
      start();
      delivery.push({ workspace });
      const timeout: SectionTimeoutState = {
        effectiveMs: sectionTimeoutSet ? sectionStatementTimeoutMs.dashboard_upcoming : initialTimeoutMs,
      };
      if (canReadDeadlines) {
        const readPreview = (section: DatabaseTransaction, view: 'upcoming' | 'expired') =>
          this.deadlines.readPreviewPage(section, scope, { view }, deadlinePage);
        const deliverUpcoming = (upcoming: Awaited<ReturnType<MembershipDeadlinesService['readPreviewPage']>> | null) =>
          delivery.push({ upcoming });
        const expired = await readDeadlineSections(
          tx, signal, deadline, timeout,
          readPreview,
          deliverUpcoming,
        );
        if (showOverdue) {
          delivery.push({ expired: expired ?? null });
          const overdue = await readSection(tx, signal, deadline, timeout, 'dashboard_overdue', (section) =>
            this.deadlines.readOverduePreviewPage(section, scope, deadlinePage));
          if (!canReadCash) return { overdue: overdue ?? null };
          delivery.push({ overdue: overdue ?? null });
        } else {
          if (!canReadCash) return { expired: expired ?? null };
          delivery.push({ expired: expired ?? null });
        }
      } else if (showOverdue) {
        const overdue = await readSection(tx, signal, deadline, timeout, 'dashboard_overdue', (section) =>
          this.deadlines.readOverduePreviewPage(section, scope, deadlinePage));
        if (!canReadCash) return { overdue: overdue ?? null };
        delivery.push({ overdue: overdue ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(
          tx, signal, deadline, timeout, 'dashboard_cash_summary',
          (section, beforeExpensiveRead, sectionTimeoutMs) =>
            this.financial.readDashboardCashSummary(section, scope, beforeExpensiveRead, sectionTimeoutMs),
          scope.role === 'owner',
        );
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

function nextTimeoutMs(signal: AbortSignal, deadline: number, ceilingMs: number): number {
  signal.throwIfAborted();
  const timeoutMs = Math.min(ceilingMs, Math.floor(deadline - performance.now()));
  if (timeoutMs < 1) throw new DashboardBudgetExhausted();
  return timeoutMs;
}

async function boundStatementTimeout(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  ceilingMs: number,
  configuredMs: number | undefined,
  reuse: 'at-most' | 'exact' = 'at-most',
): Promise<number> {
  const timeoutMs = nextTimeoutMs(signal, deadline, ceilingMs);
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

type SectionWork<T> = (
  section: DatabaseTransaction,
  rearm: () => Promise<void>,
  raisedTimeoutMs: number | undefined,
) => Promise<T>;

function raisedTimeoutMs(
  signal: AbortSignal,
  deadline: number,
  ceilingMs: number,
  effectiveMs: number | undefined,
): number | undefined {
  const timeoutMs = nextTimeoutMs(signal, deadline, ceilingMs);
  return effectiveMs !== undefined && effectiveMs < timeoutMs ? timeoutMs : undefined;
}

async function inSavepoint<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  ceilingMs: number,
  work: SectionWork<T>,
  bindsScopeFirst = false,
): Promise<T> {
  const { result, configuredMs } = await tx.transaction(async (section) => {
    const raisedMs = bindsScopeFirst ? raisedTimeoutMs(signal, deadline, ceilingMs, timeout.effectiveMs) : undefined;
    let configuredMs = raisedMs
      ?? await boundStatementTimeout(section, signal, deadline, ceilingMs, timeout.effectiveMs, 'exact');
    const result = await work(section, async () => {
      configuredMs = await boundStatementTimeout(section, signal, deadline, ceilingMs, configuredMs);
    }, raisedMs);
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
  work: SectionWork<T>,
  bindsScopeFirst = false,
): Promise<T | undefined> {
  if (!sectionHasBudget(signal, deadline)) return undefined;
  try {
    return await runObservedDatabaseTransaction(operation, () =>
      inSavepoint(tx, signal, deadline, timeout, sectionStatementTimeoutMs[operation], work, bindsScopeFirst),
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
