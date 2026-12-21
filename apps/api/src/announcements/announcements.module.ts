import { AdminProvisioningModule } from '../admin-provisioning/admin-provisioning.module.js';
import { AnnouncementManagementController } from './announcement-management.controller.js';
import { Controller, Get, Headers, Module } from '@nestjs/common';
import { and, desc, eq, isNull, lte, sql } from 'drizzle-orm';
import { AuthorizationModule } from '../authorization/authorization.module.js';
import { AuthModule, CredentialGateExempt } from '../auth/auth.module.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { readCustomerScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { announcements } from '../database/schema/announcements.schema.js';
import { announcementSummary } from './announcement-summary.js';

const summaryFields = {
  total: sql<number>`count(*) over()`.mapWith(Number),
  delay: sql<number | null>`extract(epoch from (min(${announcements.expiresAt}) over() - now())) * 1000`.mapWith(Number),
  importantAnnouncement: sql<{ id: string; title: string; body: string; publishedAt: string; priority: 'important' } | null>`
    first_value(CASE WHEN ${announcements.priority} = 'important' THEN jsonb_build_object(
      'id', ${announcements.id}, 'title', ${announcements.title}, 'body', ${announcements.body},
      'publishedAt', ${announcements.publishedAt}, 'priority', ${announcements.priority}
    ) END) OVER (ORDER BY (${announcements.priority} = 'important') DESC, ${announcements.publishedAt} DESC, ${announcements.id} DESC)`,
};

function activeIn(scope: CustomerScope, authUserId: string) {
  const assigned = scope.siteIds.length ? sql`EXISTS (
    SELECT 1 FROM app.announcement_sites s
    WHERE s.organization_id = ${announcements.organizationId} AND s.announcement_id = ${announcements.id}
      AND s.site_id IN ${scope.siteIds}
  )` : sql`false`;
  const matchingRole = sql`EXISTS (
    SELECT 1 FROM app.announcement_roles r
    WHERE r.organization_id = ${announcements.organizationId} AND r.announcement_id = ${announcements.id}
      AND ((r.role = ${scope.role} AND r.custom_role_id IS NULL) OR (r.custom_role_id = (
        SELECT m.custom_role_id FROM app.staff_memberships m
        WHERE m.organization_id = ${scope.organizationId} AND m.auth_user_id = ${authUserId} AND m.revoked_at IS NULL
      )))
  )`;
  const senderIsOwner = scope.role === 'owner' ? sql`NOT (${announcements.targeted} AND ${announcements.createdBy} = (
    SELECT m.id FROM app.staff_memberships m
    WHERE m.organization_id = ${scope.organizationId} AND m.auth_user_id = ${authUserId}
      AND m.revoked_at IS NULL AND m.role = 'owner'
  ))` : undefined;
  return and(eq(announcements.organizationId, scope.organizationId), isNull(announcements.withdrawnAt),
    lte(announcements.publishedAt, sql`now()`),
    sql`(${announcements.expiresAt} IS NULL OR ${announcements.expiresAt} > now())`,
    sql`(NOT ${announcements.targetedRoles} OR ${matchingRole})`,
    scope.role === 'owner' ? undefined : sql`(NOT ${announcements.targeted} OR ${assigned})`, senderIsOwner);
}

@CustomerDomainHttp()
@Controller('announcements')
export class AnnouncementsController {
  constructor(private readonly gate: CredentialGateService) {}

  @CredentialGateExempt()
  @Get('count')
  count(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const [row] = await db.select(summaryFields).from(announcements).where(activeIn(scope, user.id)).limit(1);
        return announcementSummary(row);
      }));
  }

  @CredentialGateExempt()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const { id, title, body, publishedAt, priority } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, priority, ...summaryFields })
          .from(announcements)
          .where(activeIn(scope, user.id))
          .orderBy(desc(publishedAt), desc(id)).limit(20);
        return {
          ...announcementSummary(rows[0]),
          items: rows.map((row) => ({
            id: row.id, priority: row.priority, title: row.title, body: row.body, publishedAt: row.publishedAt.toISOString(),
          })),
        };
      }));
  }
}

@Module({ imports: [AuthModule, AuthorizationModule, AdminProvisioningModule], controllers: [AnnouncementsController, AnnouncementManagementController] })
export class AnnouncementsModule {}
