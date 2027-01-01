import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AnnouncementManagementController } from './announcement-management.controller.js';
import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post } from '@nestjs/common';
import { desc, sql } from 'drizzle-orm';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { AuthModule, CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { assertActiveOrganization, readCustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { announcementReads, announcements } from '../database/schema/announcements.schema.js';
import { readOwnerSubscription, syncOwnerSubscriptionReminder } from '../gym-subscriptions/owner-subscription.js';
import { staffNotificationPage } from '../notifications/notification-items.js';
import { ownReading, readState, receivableIn, recordReading, unreadAnnouncement } from './announcement-readings.js';
import {
  announcementSummary, withCashShiftReminders, announcementSummaryProjection, workspaceAnnouncementSummary, type ImportantAnnouncement,
} from './announcement-summary.js';

const summaryFields = {
  total: sql<number>`count(*) over()`.mapWith(Number),
  unread: sql<number>`count(*) FILTER (WHERE ${unreadAnnouncement}) over()`.mapWith(Number),
  delay: sql<number | null>`extract(epoch from (min(${announcements.expiresAt}) over() - now())) * 1000`.mapWith(Number),
  importantAnnouncement: sql<ImportantAnnouncement | null>`
    first_value(CASE WHEN ${announcements.priority} = 'important' THEN jsonb_build_object(
      'id', ${announcements.id}, 'title', ${announcements.title}, 'body', ${announcements.body},
      'publishedAt', ${announcements.publishedAt}, 'priority', ${announcements.priority},
      'read', ${readState}
    ) END) OVER (ORDER BY (${announcements.priority} = 'important') DESC, ${announcements.publishedAt} DESC, ${announcements.id} DESC)`,
};

@CustomerDomainHttp()
@Controller('announcements')
export class AnnouncementsController {
  constructor(
    private readonly gate: CredentialGateService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  @CredentialGateInService()
  @Get('count')
  count(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements', rbacRollout: this.rbacRollout }, async (db, scope) => {
        if (scope.organizationStatus === 'provisioning')
          throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const [row] = await db.execute<{ summary: unknown }>(sql`
          SELECT ${announcementSummaryProjection(user.id, scope.organizationId)} AS summary
        `);
        return workspaceAnnouncementSummary(row?.summary) ?? announcementSummary();
      }));
  }

  @CredentialGateInService()
  @Get()
  async list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    const first = await this.readAnnouncementList(user, organizationHeader, true);
    const syncOrganizationId = first.syncOrganizationId;
    if (!syncOrganizationId && !first.syncCashOrganizationId) return first.payload;
    try {
      await this.gate.withAllowedIdentityWrite(user, async tx => {
        if(syncOrganizationId)await syncOwnerSubscriptionReminder(tx,syncOrganizationId);
        if(first.syncCashOrganizationId)await tx.execute(sql`SELECT private.sync_cash_late_notices(${first.syncCashOrganizationId}::uuid)`);
      });
      return (await this.readAnnouncementList(user, organizationHeader, false)).payload;
    } catch {
      return first.payload;
    }
  }

  private readAnnouncementList(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    checkSubscriptionReminder: boolean,
  ) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements', rbacRollout: this.rbacRollout }, async (db, scope) => {
        if (scope.organizationStatus === 'provisioning')
          throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        let syncOrganizationId: string | null = null;
        let syncCashOrganizationId:string|null=null;
        if(checkSubscriptionReminder&&scope.organizationStatus==="active"){
          const [due]=await db.execute<{needed:boolean}>(sql`SELECT private.cash_late_notice_needed(${scope.organizationId}::uuid) AS needed`);
          if(due?.needed)syncCashOrganizationId=scope.organizationId;
        }
        if (checkSubscriptionReminder && scope.role === 'owner') {
          const subscription = await readOwnerSubscription(db, scope.organizationId);
          if (subscription.needsReminderSync) syncOrganizationId = scope.organizationId;
        }
        if (scope.organizationStatus !== 'active') {
          const { unread: unreadNotifications, cashShiftReminders, ...notifications } = await staffNotificationPage(db, scope);
          return {
            syncOrganizationId,syncCashOrganizationId,
            payload: {
              ...withCashShiftReminders(announcementSummary(undefined, unreadNotifications),cashShiftReminders),
              notifications,
              items: [],
            },
          };
        }
        const { id, title, body, publishedAt, priority } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, priority, read: readState, ...summaryFields })
          .from(announcements)
          .leftJoin(announcementReads, ownReading(scope))
          .where(receivableIn(scope, user.id))
          .orderBy(desc(publishedAt), desc(id)).limit(20);
        const { unread: unreadNotifications, cashShiftReminders, ...notifications } = await staffNotificationPage(db, scope);
        return {
          syncOrganizationId,syncCashOrganizationId,
          payload: {
            ...withCashShiftReminders(announcementSummary(rows[0], unreadNotifications),cashShiftReminders),
            notifications,
            items: rows.map((row) => ({
              id: row.id, priority: row.priority, title: row.title, body: row.body, publishedAt: row.publishedAt.toISOString(), read: row.read,
            })),
          },
        };
      }));
  }

  @CredentialGateInTransaction()
  @Post(':id/read')
  @HttpCode(200)
  markRead(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Param('id') rawId: unknown, @Body() raw: unknown) {
    return this.gate.withAllowedIdentityWrite(user, (tx) => {
      if (bodyRecord(raw, ['read']).read !== true) invalidRequest();
      const id = uuid(rawId);
      return readCustomerScope(tx, user, { organizationHeader, resource: 'announcements', rbacRollout: this.rbacRollout }, (db, scope) => {
        assertActiveOrganization(scope);
        return recordReading(db, scope, id, receivableIn(scope, user.id));
      });
    });
  }
}

@Module({ imports: [AuthModule, AuthorizationModule, AdminProvisioningModule], controllers: [AnnouncementsController, AnnouncementManagementController] })
export class AnnouncementsModule {}
