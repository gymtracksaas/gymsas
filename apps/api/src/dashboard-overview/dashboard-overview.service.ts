import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import { isCustomerPermissionEffective, resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { localStatementTimeoutSql } from '../database/read-budget.js';
import {
  deadlineMemberPermission,
  deadlinePermission,
  MembershipDeadlinesService,
} from '../membership-deadlines/membership-deadlines.service.js';
import { firstVisibleMembership, visibleMembershipCount } from '../me/me.service.js';
import { loadSelectedWorkspace } from '../me/selected-workspace.js';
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

const sectionStatementTimeoutMs: Record<DashboardSection, number> = {
  dashboard_upcoming: 2_000,
  dashboard_expired: 2_000,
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
      const scope = await resolveScope(tx, user.id, entry.organizationId);
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);
      const workspace = await loadSelectedWorkspace(tx, user, scope.organizationId, this.rbacRollout);
      if (!workspace) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');

      signal.throwIfAborted();
      start();
      delivery.push({ workspace });
      const timeout: SectionTimeoutState = { effectiveMs: initialTimeoutMs };
      if (canReadDeadlines) {
        const upcoming = await readSection(tx, signal, deadline, timeout, 'dashboard_upcoming', (section) => this.deadlines.readPage(section, scope, { view: 'upcoming' }, deadlinePage));
        delivery.push({ upcoming: upcoming ?? null });
        const expired = await readSection(tx, signal, deadline, timeout, 'dashboard_expired', (section) => this.deadlines.readPage(section, scope, { view: 'expired' }, deadlinePage));
        if (!canReadCash) return { expired: expired ?? null };
        delivery.push({ expired: expired ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(tx, signal, deadline, timeout, 'dashboard_cash_summary', (section, beforeExpensiveRead) => this.financial.readSummary(section, scope, beforeExpensiveRead));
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
  const [row] = await runObservedDatabaseTransaction('dashboard_entry', () => tx.execute<DashboardEntryRow>(sql`
    SELECT ${platformAdminEligibility(user.id)} AS "platformAdmin",
      ${visibleMembershipCount(user.id, rollout)} AS "organizationCount",
      ${firstVisibleMembership(user.id, rollout)} AS first
  `));
  if (!row) throw new Error('Missing dashboard entry projection');
  return dashboardEntryDecision(row);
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

async function readSection<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  operation: DashboardSection,
  work: (section: DatabaseTransaction, beforeExpensiveRead: () => Promise<void>) => Promise<T>,
): Promise<T | undefined> {
  signal.throwIfAborted();
  if (Math.floor(deadline - performance.now()) < 1) {
    recordRequestMetric('dashboard_sections_skipped', 1);
    return undefined;
  }
  try {
    return await runObservedDatabaseTransaction(operation, async () => {
      const { result, configuredMs } = await tx.transaction(async (section) => {
        const ceilingMs = sectionStatementTimeoutMs[operation];
        let configuredMs = await boundStatementTimeout(section, signal, deadline, ceilingMs, timeout.effectiveMs, 'exact');
        const result = await work(section, async () => {
          configuredMs = await boundStatementTimeout(section, signal, deadline, ceilingMs, configuredMs);
        });
        return { result, configuredMs };
      });
      timeout.effectiveMs = configuredMs;
      return result;
    });
  } catch (error) {
    timeout.effectiveMs = undefined;
    recordRequestMetric(degradedSectionMetric(error, signal), 1);
    signal.throwIfAborted();
    return undefined;
  }
}
