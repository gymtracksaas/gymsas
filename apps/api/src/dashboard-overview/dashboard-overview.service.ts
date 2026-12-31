import { Injectable, Optional } from '@nestjs/common';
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
  type DeadlinePreviewPage,
  MembershipDeadlinesService,
  periodsPermission,
} from '../membership-deadlines/membership-deadlines.service.js';
import { visibleMembershipEntrySummary } from '../me/me.service.js';
import { OwnerSubscriptionService } from '../gym-subscriptions/owner-subscription.service.js';
import { cashSummaryPermission, FinancialReadService } from '../payments/financial-read.service.js';
import { platformAdminEligibility } from '../platform-admin/platform-admin.service.js';
import type { OptionalSetupStep } from '../setup-checklist/optional-steps.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { isDatabaseTimeout, recordRequestMetric, runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

const deadlinePage = { limit: 6, offset: 0 };

export const DASHBOARD_REQUEST_BUDGET_MS = 8_000;
const DASHBOARD_CLEANUP_RESERVE_MS = 1_000;

type DashboardSection = 'dashboard_setup_checklist' | 'dashboard_subscription' | 'dashboard_upcoming' | 'dashboard_expired' | 'dashboard_overdue' | 'dashboard_cash_summary';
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
  dashboard_setup_checklist: 2_000,
  dashboard_subscription: 1_000,
  dashboard_upcoming: 2_000,
  dashboard_expired: 2_000,
  dashboard_overdue: 1_000,
  dashboard_cash_summary: 5_000,
};

@Injectable()
export class DashboardOverviewService {
  constructor(
    private readonly credentialGate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState,
    private readonly deadlines: MembershipDeadlinesService,
    private readonly financial: FinancialReadService,
    @Optional() private readonly ownerSubscription?: OwnerSubscriptionService,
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
    let pendingReminderSyncOrgId: string | null = null;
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
      const { scope, workspace, sectionTimeoutSet, setupChecklist, scheduleToday } = await resolveScopeWithWorkspace(
        tx, user, entry.organizationId, this.rbacRollout, sectionStatementTimeoutMs.dashboard_upcoming,
      );
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);
      const canReadPeriods = isCustomerPermissionEffective(scope, periodsPermission, this.rbacRollout);
      if (!workspace) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');

      signal.throwIfAborted();
      start();
      delivery.push({ workspace });
      if (scheduleToday != null && isCustomerPermissionEffective(scope, {resource:'schedule', permission:'schedule.read'}, this.rbacRollout)) delivery.push({ staffSchedule: scheduleToday });
      const timeout: SectionTimeoutState = {
        effectiveMs: sectionTimeoutSet ? sectionStatementTimeoutMs.dashboard_upcoming : initialTimeoutMs,
      };
      if (scope.role === 'owner' && scope.organizationStatus === 'active' && setupChecklist?.visible === true) {
        const skippedSteps = setupChecklist.skippedSteps;
        const checklist = await readSection(
          tx, signal, deadline, timeout, 'dashboard_setup_checklist',
          async (section, _rearm, sectionTimeoutMs) => {
            await runObservedDatabaseTransaction('staff_admin_scope_bind', async () =>
              bindStaffAdminScope(section, scope, sectionTimeoutMs),
            );
            return readSetupChecklist(section, scope.organizationId, skippedSteps);
          },
          true,
        );
        delivery.push({ setupChecklist: checklist ?? null });
      }
      const ownerSub = this.ownerSubscription;
      if (scope.role === 'owner' && ownerSub) {
        const subscriptionRead = await readSection(
          tx, signal, deadline, timeout, 'dashboard_subscription',
          (section) => ownerSub.readInTransaction(section, scope.organizationId),
          true,
        );
        if (subscriptionRead?.needsReminderSync) pendingReminderSyncOrgId = scope.organizationId;
        delivery.push({ subscription: subscriptionRead?.subscription ?? null });
      }
      if (canReadDeadlines) {
        const late = await readDeadlineSections(tx, signal, deadline, timeout, {
          view: (section, view) => this.deadlines.readPreviewPage(section, scope, { view }, deadlinePage),
          late: canReadPeriods ? (section) => this.deadlines.readLatePreviewPages(section, scope, deadlinePage) : undefined,
        }, (upcoming) => delivery.push({ upcoming }));
        const expired = { expired: late.expired ?? null };
        if (!canReadPeriods && !canReadCash) return expired;
        delivery.push(expired);
        if (canReadPeriods) {
          const overdue = { overdue: late.overdue ?? null };
          if (!canReadCash) return overdue;
          delivery.push(overdue);
        }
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
    if (pendingReminderSyncOrgId && this.ownerSubscription) {
      await this.ownerSubscription.syncReminderSafely(user, pendingReminderSyncOrgId);
    }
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

type SetupChecklistRow = {
  gym: boolean;
  plan: boolean;
  member: boolean;
  staff: boolean;
  offers: boolean;
  insurance: boolean;
  fees: boolean;
  schedule: boolean;
  payment: boolean;
};

type SetupChecklist = {
  steps: {
    gym: boolean;
    plan: boolean;
    member: boolean;
    staff: boolean;
    offers: boolean;
    insurance: boolean;
    fees: boolean;
    schedule: boolean;
    payment: boolean;
  };
  skippedSteps: OptionalSetupStep[];
};

async function readSetupChecklist(
  tx: DatabaseTransaction,
  organizationId: string,
  skippedSteps: OptionalSetupStep[],
): Promise<SetupChecklist> {
  const [row] = await tx.execute<SetupChecklistRow>(sql`
    SELECT
      EXISTS (
        SELECT 1 FROM app.organizations AS organization
        WHERE organization.id = ${organizationId}
          AND organization.logo_version IS NOT NULL
          AND (
            btrim(COALESCE(organization.phone, '')) <> ''
            OR btrim(COALESCE(organization.address, '')) <> ''
          )
        LIMIT 1
      ) AS gym,
      EXISTS (
        SELECT 1 FROM app.membership_plans AS plan
        WHERE plan.organization_id = ${organizationId}
        LIMIT 1
      ) AS plan,
      EXISTS (
        SELECT 1 FROM app.customers AS customer
        WHERE customer.organization_id = ${organizationId}
          AND customer.archived_at IS NULL
        LIMIT 1
      ) AS member,
      EXISTS (
        SELECT 1 FROM app.staff_memberships AS membership
        WHERE membership.organization_id = ${organizationId}
          AND membership.revoked_at IS NULL
          AND membership.role IS DISTINCT FROM 'owner'
        LIMIT 1
      ) AS staff,
      EXISTS (
        SELECT 1 FROM app.offers AS offer
        WHERE offer.organization_id = ${organizationId}
        LIMIT 1
      ) AS offers,
      EXISTS (SELECT 1 FROM app.organization_insurance_settings AS insurance
        WHERE insurance.organization_id = ${organizationId} AND insurance.enabled) AS insurance,
      EXISTS (SELECT 1 FROM app.organization_schedule_settings setting WHERE setting.organization_id = ${organizationId} AND setting.enabled) AS schedule,
      EXISTS (SELECT 1 FROM app.organization_fees fee WHERE fee.organization_id = ${organizationId} AND fee.active) AS fees,
      EXISTS (
        SELECT 1 FROM app.payments AS payment
        WHERE payment.organization_id = ${organizationId}
        LIMIT 1
      ) AS payment
  `);
  if (!row) throw new Error('Missing dashboard setup checklist projection');
  return {
    steps: {
      gym: row.gym === true,
      plan: row.plan === true,
      member: row.member === true,
      staff: row.staff === true,
      offers: row.offers === true,
      insurance: row.insurance === true,
      fees: row.fees === true,
      schedule: row.schedule === true,
      payment: row.payment === true,
    },
    skippedSteps,
  };
}

type LateLists = { expired?: DeadlinePreviewPage; overdue?: DeadlinePreviewPage };
type DeadlineReads = {
  view: (section: DatabaseTransaction, view: 'upcoming' | 'expired' | 'overdue') => Promise<DeadlinePreviewPage>;
  late: ((section: DatabaseTransaction) => Promise<LateLists>) | undefined;
};

async function readDeadlineSections(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  timeout: SectionTimeoutState,
  reads: DeadlineReads,
  deliverUpcoming: (upcoming: DeadlinePreviewPage | null) => void,
): Promise<LateLists> {
  const readLate = reads.late;
  const readAlone = (operation: 'dashboard_expired' | 'dashboard_overdue', view: 'expired' | 'overdue') =>
    readSection(tx, signal, deadline, timeout, operation, (section) => reads.view(section, view));
  const readLateAlone = async (): Promise<LateLists> => {
    const expired = await readAlone('dashboard_expired', 'expired');
    return readLate ? { expired, overdue: await readAlone('dashboard_overdue', 'overdue') } : { expired };
  };
  if (!sectionHasBudget(signal, deadline)) {
    deliverUpcoming(null);
    return readLateAlone();
  }
  let upcomingDelivered = false;
  let late: LateLists;
  try {
    late = await inSavepoint(tx, signal, deadline, timeout, sectionStatementTimeoutMs.dashboard_upcoming, async (section, rearm) => {
      const upcoming = await runObservedDatabaseTransaction('dashboard_upcoming', () => reads.view(section, 'upcoming'));
      upcomingDelivered = true;
      deliverUpcoming(upcoming);
      if (signal.aborted) return {};
      if (Math.floor(deadline - performance.now()) < 1) {
        recordRequestMetric('dashboard_sections_skipped', 1);
        return {};
      }
      await rearm();
      return readLate
        ? runObservedDatabaseTransaction('dashboard_expired_overdue', () => readLate(section))
        : { expired: await runObservedDatabaseTransaction('dashboard_expired', () => reads.view(section, 'expired')) };
    });
  } catch (error) {
    degradedSection(error, signal, timeout);
    if (upcomingDelivered && !readLate) return {};
    if (!upcomingDelivered) deliverUpcoming(null);
    return readLateAlone();
  }
  signal.throwIfAborted();
  return late;
}
