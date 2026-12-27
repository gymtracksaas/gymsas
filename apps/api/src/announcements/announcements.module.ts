import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AnnouncementManagementController } from './announcement-management.controller.js';
import { Body, Controller, Get, Headers, HttpCode, Module, Param, Post } from '@nestjs/common';
import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { AuthModule, CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { readCustomerScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import { announcementReads, announcements } from '../database/schema/announcements.schema.js';
import { receivesAnnouncement, storedAudience } from './announcement-audience.js';
import { ownReading, readState, recordReading, unreadAnnouncement } from './announcement-readings.js';
import { announcementSummary, type ImportantAnnouncement } from './announcement-summary.js';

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

function activeIn(scope: CustomerScope, authUserId: string) {
  return and(eq(announcements.organizationId, scope.organizationId), isNull(announcements.withdrawnAt),
    lte(announcements.publishedAt, sql`now()`),
    sql`(${announcements.expiresAt} IS NULL OR ${announcements.expiresAt} > now())`,
    scope.role === 'owner' ? undefined : sql`EXISTS (
      SELECT 1 FROM app.staff_memberships AS m
      WHERE m.organization_id = ${scope.organizationId} AND m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL
        AND ${receivesAnnouncement(storedAudience('announcements'))}
    )`);
}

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
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const [row] = await db.select(summaryFields).from(announcements)
          .leftJoin(announcementReads, ownReading(scope))
          .where(activeIn(scope, user.id)).limit(1);
        return announcementSummary(row);
      }));
  }

  @CredentialGateInService()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements', rbacRollout: this.rbacRollout }, async (db, scope) => {
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const { id, title, body, publishedAt, priority } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, priority, read: readState, ...summaryFields })
          .from(announcements)
          .leftJoin(announcementReads, ownReading(scope))
          .where(activeIn(scope, user.id))
          .orderBy(desc(publishedAt), desc(id)).limit(20);
        return {
          ...announcementSummary(rows[0]),
          items: rows.map((row) => ({
            id: row.id, priority: row.priority, title: row.title, body: row.body, publishedAt: row.publishedAt.toISOString(), read: row.read,
          })),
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
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        return recordReading(db, scope, id, activeIn(scope, user.id));
      });
    });
  }
}

@Module({ imports: [AuthModule, AuthorizationModule, AdminProvisioningModule], controllers: [AnnouncementsController, AnnouncementManagementController] })
export class AnnouncementsModule {}
