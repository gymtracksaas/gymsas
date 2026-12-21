import { Injectable } from '@nestjs/common';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import type { IdentityReadBudget } from '../database/database.service.js';
import { loadSelectedWorkspace } from './selected-workspace.js';

export type AccessCheckResponse = {
  organizationId: string;
  accessFingerprint: string;
};

@Injectable()
export class AccessCheckService {
  constructor(
    private readonly credentialGate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async check(
    user: AuthenticatedUser,
    organization: unknown,
    requestUrl: string,
    budget?: IdentityReadBudget,
  ): Promise<AccessCheckResponse> {
    return this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
      const organizationId = organizationHeader(organization);
      queryRecord(rawCustomerQuery(requestUrl), []);
      const workspace = await loadSelectedWorkspace(tx, user, organizationId, this.rbacRollout, 'access_check');
      if (!workspace) throw new CustomerDomainError('FORBIDDEN', 'organization_denied');
      return { organizationId: workspace.organization.id, accessFingerprint: workspace.accessFingerprint };
    }, budget);
  }
}
