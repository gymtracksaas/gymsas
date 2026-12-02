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

  read(
    user: AuthenticatedUser,
    organization: unknown,
    requestUrl: string,
    start: () => void,
    write: (section: object) => void,
  ) {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const organizationId = organizationHeader(organization);
      queryRecord(rawCustomerQuery(requestUrl), []);
      const scope = await resolveScope(tx, user.id, organizationId);
      const canReadDeadlines = isCustomerPermissionEffective(scope, deadlinePermission, this.rbacRollout)
        && isCustomerPermissionEffective(scope, deadlineMemberPermission, this.rbacRollout);
      const canReadCash = isCustomerPermissionEffective(scope, cashSummaryPermission, this.rbacRollout);

      start();
      if (canReadDeadlines) {
        const upcoming = await readSection(tx, 'dashboard_upcoming', (section) => this.deadlines.readPage(section, scope, { view: 'upcoming' }, deadlinePage));
        write({ upcoming: upcoming ?? null });
        const expired = await readSection(tx, 'dashboard_expired', (section) => this.deadlines.readPage(section, scope, { view: 'expired' }, deadlinePage));
        write({ expired: expired ?? null });
      }
      if (canReadCash) {
        const summary = await readSection(tx, 'dashboard_cash_summary', (section) => this.financial.readSummary(section, scope));
        write({ summary: summary ?? null });
      }
    });
  }
}

async function readSection<T>(
  tx: DatabaseTransaction,
  operation: DatabaseOperationName,
  work: (section: DatabaseTransaction) => Promise<T>,
): Promise<T | undefined> {
  try {
    return await runObservedDatabaseTransaction(operation, () => tx.transaction(work));
  } catch {
    return undefined;
  }
}
