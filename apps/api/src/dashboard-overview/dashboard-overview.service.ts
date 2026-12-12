import { Injectable } from '@nestjs/common';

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
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import type { DatabaseOperationName } from '../telemetry/telemetry.runtime.js';

const deadlinePage = { limit: 6, offset: 0 };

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
  ) {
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
        const upcoming = await readSection(tx, signal, 'dashboard_upcoming', (section) => this.deadlines.readPage(section, scope, { view: 'upcoming' }, deadlinePage));
        await write({ upcoming: upcoming ?? null });
        const expired = await readSection(tx, signal, 'dashboard_expired', (section) => this.deadlines.readPage(section, scope, { view: 'expired' }, deadlinePage));
        if (!canReadCash) return { expired: expired ?? null };
        await write({ expired: expired ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(tx, signal, 'dashboard_cash_summary', (section) => this.financial.readSummary(section, scope));
        return { summary: summary ?? null };
      }
    }, {
      acquisitionTimeoutMs: 2_000,
      statementTimeoutMs: 5_000,
      lockTimeoutMs: 2_000,
      signal,
    });
    signal.throwIfAborted();
    if (finalSection) await write(finalSection);
  }
}

async function readSection<T>(
  tx: DatabaseTransaction,
  signal: AbortSignal,
  operation: DatabaseOperationName,
  work: (section: DatabaseTransaction) => Promise<T>,
): Promise<T | undefined> {
  signal.throwIfAborted();
  try {
    return await runObservedDatabaseTransaction(operation, () => tx.transaction((section) => {
      signal.throwIfAborted();
      return work(section);
    }));
  } catch {
    signal.throwIfAborted();
    return undefined;
  }
}
