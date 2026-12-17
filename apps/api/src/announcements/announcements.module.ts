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
import { readCustomerScope } from '../customer-domain/scope/customer-scope.js';
import { announcements } from '../database/schema/announcements.schema.js';

function activeIn(organizationId: string) {
  return and(eq(announcements.organizationId, organizationId), isNull(announcements.withdrawnAt), lte(announcements.publishedAt, sql`now()`));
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
        const [row] = await db.select({ total: sql<number>`count(*)`.mapWith(Number) })
          .from(announcements).where(activeIn(scope.organizationId));
        return { total: row?.total ?? 0 };
      }));
  }

  @CredentialGateExempt()
  @Get()
  list(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown) {
    return this.gate.withAllowedIdentityRead(user, (tx) =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
        const { id, title, body, publishedAt } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, total: sql<number>`count(*) over()`.mapWith(Number) })
          .from(announcements)
          .where(activeIn(scope.organizationId))
          .orderBy(desc(publishedAt), desc(id)).limit(20);
        return {
          total: rows[0]?.total ?? 0,
          items: rows.map((row) => ({
            id: row.id, title: row.title, body: row.body, publishedAt: row.publishedAt.toISOString(),
          })),
        };
      }));
  }
}

@Module({ imports: [AuthModule, AuthorizationModule, AdminProvisioningModule], controllers: [AnnouncementsController, AnnouncementManagementController] })
export class AnnouncementsModule {}
