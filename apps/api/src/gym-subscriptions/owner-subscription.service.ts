import { Injectable } from '@nestjs/common';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { resolveScope } from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import {
  readOwnerSubscription,
  syncOwnerSubscriptionReminder,
  type OwnerSubscription,
  type OwnerSubscriptionRead,
} from './owner-subscription.js';

@Injectable()
export class OwnerSubscriptionService {
  constructor(private readonly gate: CredentialGateService) {}

  readInTransaction(tx: DatabaseTransaction, organizationId: string): Promise<OwnerSubscriptionRead> {
    return readOwnerSubscription(tx, organizationId);
  }

  async syncReminderSafely(user: AuthenticatedUser, organizationId: string): Promise<void> {
    try {
      await this.gate.withAllowedIdentityWrite(user, (tx) => syncOwnerSubscriptionReminder(tx, organizationId));
    } catch {
    }
  }

  async getForOwner(
    user: AuthenticatedUser,
    organizationId: string,
    budget?: IdentityReadBudget,
  ): Promise<{ subscription: OwnerSubscription | null }> {
    const result = await this.gate.withAllowedIdentityRead(
      user,
      async (tx) => {
        const scope = await resolveScope(tx, user.id, organizationId);
        if (scope.role !== 'owner') {
          throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        }
        return readOwnerSubscription(tx, scope.organizationId);
      },
      budget,
    );
    if (result.needsReminderSync) {
      await this.syncReminderSafely(user, organizationId);
    }
    return { subscription: result.subscription };
  }
}
