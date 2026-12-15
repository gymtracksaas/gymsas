import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/index.js';
import { isCustomerPermissionEffective, resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  deadlineMemberPermission,
  deadlinePermission,
  MembershipDeadlinesService,
} from '../membership-deadlines/membership-deadlines.service.js';
import { cashSummaryPermission, FinancialReadService } from '../payments/financial-read.service.js';
import { isDatabaseTimeout, recordRequestMetric, runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

const deadlinePage = { limit: 6, offset: 0 };

export const DASHBOARD_REQUEST_BUDGET_MS = 8_000;
const DASHBOARD_CLEANUP_RESERVE_MS = 1_000;

type DashboardSection = 'dashboard_upcoming' | 'dashboard_expired' | 'dashboard_cash_summary';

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
      const organizationId = organizationHeader(organization);
      queryRecord(rawCustomerQuery(requestUrl), []);
      signal.throwIfAborted();
      const scope = await resolveScope(tx, user.id, organizationId);
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);

      signal.throwIfAborted();
      start();
      if (canReadDeadlines) {
        const upcoming = await readSection(tx, signal, deadline, 'dashboard_upcoming', (section) => this.deadlines.readPage(section, scope, { view: 'upcoming' }, deadlinePage));
        delivery.push({ upcoming: upcoming ?? null });
        const expired = await readSection(tx, signal, deadline, 'dashboard_expired', (section) => this.deadlines.readPage(section, scope, { view: 'expired' }, deadlinePage));
        if (!canReadCash) return { expired: expired ?? null };
        delivery.push({ expired: expired ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(tx, signal, deadline, 'dashboard_cash_summary', (section) => this.financial.readSummary(section, scope));
        return { summary: summary ?? null };
      }
    }, {
      acquisitionTimeoutMs: 2_000,
      statementTimeoutMs: 5_000,
      lockTimeoutMs: 2_000,
      signal,
      deadline,
    }).catch(async (error: unknown) => {
      await delivery.settle();
      throw error;
    });
    signal.throwIfAborted();
    if (finalSection) delivery.push(finalSection);
    await delivery.done();
  }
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
  constructor() {
    super('Dashboard request budget exhausted');
  }
}

function degradedSectionMetric(error: unknown) {
  if (error instanceof DashboardBudgetExhausted) return 'dashboard_sections_skipped';
  return isDatabaseTimeout(error) ? 'dashboard_section_timeouts' : 'dashboard_section_failures';
}

async function readSection<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  deadline: number,
  operation: DashboardSection,
  work: (section: DatabaseTransaction) => Promise<T>,
): Promise<T | undefined> {
  signal.throwIfAborted();
  if (Math.floor(deadline - performance.now()) < 1) {
    recordRequestMetric('dashboard_sections_skipped', 1);
    return undefined;
  }
  try {
    return await runObservedDatabaseTransaction(operation, () => tx.transaction(async (section) => {
      signal.throwIfAborted();
      const timeoutMs = Math.min(sectionStatementTimeoutMs[operation], Math.floor(deadline - performance.now()));
      if (timeoutMs < 1) throw new DashboardBudgetExhausted();
      await section.execute(sql`SELECT set_config('statement_timeout', ${String(timeoutMs)}, true)`);
      return work(section);
    }));
  } catch (error) {
    signal.throwIfAborted();
    recordRequestMetric(degradedSectionMetric(error), 1);
    return undefined;
  }
}
