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

function refreshDelay(milliseconds: number | null | undefined) {
  return milliseconds == null ? {} : { refreshAfterMs: Math.max(1, Math.ceil(milliseconds)) };
}

function activeIn(scope: CustomerScope) {
  const assigned = scope.siteIds.length ? sql`EXISTS (
    SELECT 1 FROM app.announcement_sites s
    WHERE s.organization_id = ${announcements.organizationId} AND s.announcement_id = ${announcements.id}
      AND s.site_id IN ${scope.siteIds}
  )` : sql`false`;
  return and(eq(announcements.organizationId, scope.organizationId), isNull(announcements.withdrawnAt),
    lte(announcements.publishedAt, sql`now()`),
    sql`(${announcements.expiresAt} IS NULL OR ${announcements.expiresAt} > now())`,
    scope.role === 'owner' ? undefined : sql`(NOT ${announcements.targeted} OR ${assigned})`);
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
        const [row] = await db.select({
          total: sql<number>`count(*)`.mapWith(Number),
          delay: sql<number | null>`extract(epoch from (min(${announcements.expiresAt}) - now())) * 1000`.mapWith(Number),
        })
          .from(announcements).where(activeIn(scope));
        return { total: row?.total ?? 0, ...refreshDelay(row?.delay) };
      }));
  }

  @CredentialGateExempt()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const { id, title, body, publishedAt } = announcements;
        const rows = await db.select({ id, title, body, publishedAt,
          total: sql<number>`count(*) over()`.mapWith(Number),
          delay: sql<number | null>`extract(epoch from (min(${announcements.expiresAt}) over() - now())) * 1000`.mapWith(Number),
        })
          .from(announcements)
          .where(activeIn(scope))
          .orderBy(desc(publishedAt), desc(id)).limit(20);
        return {
          total: rows[0]?.total ?? 0, ...refreshDelay(rows[0]?.delay),
          items: rows.map((row) => ({
            id: row.id, title: row.title, body: row.body, publishedAt: row.publishedAt.toISOString(),
          })),
        };
      }));
  }
}

@Module({ imports: [AuthModule, AuthorizationModule, AdminProvisioningModule], controllers: [AnnouncementsController, AnnouncementManagementController] })
export class AnnouncementsModule {}
