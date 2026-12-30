import { Body, Controller, Headers, HttpCode, Param, Post } from '@nestjs/common';
import { readTrackedAnnouncementsUntil } from '../announcements/announcement-readings.js';
import { CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { readCustomerScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { readStaffNotification, readStaffNotificationsUntil, shownUntil } from './notification-items.js';

@CustomerDomainHttp()
@Controller('notifications')
export class NotificationsController {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  @CredentialGateInTransaction()
  @Post('read-all')
  @HttpCode(200)
  markAllRead(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Body() raw: unknown) {
    return this.write(user, organizationHeader, () => {
      const until = shownUntil(bodyRecord(raw, ['until']).until);
      return async (tx, scope) => {
        await readStaffNotificationsUntil(tx, scope, until);
        if (scope.organizationStatus === 'active') {
          await readTrackedAnnouncementsUntil(tx, scope, user.id, until);
        }
        return { until };
      };
    });
  }

  @CredentialGateInTransaction()
  @Post(':id/read')
  @HttpCode(200)
  markRead(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Param('id') rawId: unknown, @Body() raw: unknown) {
    return this.write(user, organizationHeader, () => {
      if (bodyRecord(raw, ['read']).read !== true) invalidRequest();
      const id = uuid(rawId);
      return async (tx, scope) => {
        const opened = await readStaffNotification(tx, scope, id);
        if (!opened) throw new CustomerDomainError('NOT_FOUND');
        return opened;
      };
    });
  }

  private write<T>(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    prepare: () => (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  ): Promise<T> {
    return this.gate.withAllowedIdentityWrite(user, (tx) => {
      const work = prepare();
      return readCustomerScope(tx, user, { organizationHeader, resource: 'announcements', rbacRollout: this.rbacRollout }, (db, scope) => {
        if (scope.organizationStatus === 'provisioning')
          throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        return work(db, scope);
      });
    });
  }
}
