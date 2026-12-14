import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req } from '@nestjs/common';
import { and, desc, eq, isNull, sql } from 'drizzle-orm';
import type { Request } from 'express';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateExempt, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { deferredInput, readCustomerScope, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService } from '../database/database.service.js';
import { announcements } from '../database/schema/announcements.schema.js';
import { staffMemberships } from '../database/schema/index.js';

function requireOwner(scope: CustomerScope) {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
}

function publication(raw: unknown, key: unknown) {
  const input = bodyRecord(raw, ['title', 'body']);
  const title = trimmedText(input.title, 150);
  const body = trimmedText(input.body, 4000);
  if (title.includes('\0') || body.includes('\0')) invalidRequest();
  return { title, body, publicationKey: uuid(key) };
}

@CustomerDomainHttp()
@Controller('announcements')
export class AnnouncementManagementController {
  constructor(
    private readonly database: DatabaseService,
    private readonly gate: CredentialGateService,
    private readonly audit: AdminAuditService,
  ) {}

  @CredentialGateExempt()
  @Get('history')
  history(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Req() request: Request) {
    return this.gate.withAllowedIdentityRead(user, tx =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        requireOwner(scope);
        const { offset, limit } = pagination(queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset']));
        const { id, title, body, publishedAt, withdrawnAt } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, withdrawnAt }).from(announcements)
          .where(eq(announcements.organizationId, scope.organizationId))
          .orderBy(desc(publishedAt), desc(id)).limit(limit + 1).offset(offset);
        return { items: rows.slice(0, limit).map(row => ({
          ...row, publishedAt: row.publishedAt.toISOString(), withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
        })), limit, offset, hasMore: rows.length > limit };
      }));
  }

  @CredentialGateInTransaction()
  @Post()
  publish(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Body() raw: unknown, @Headers('idempotency-key') key: unknown) {
    const input = deferredInput(() => publication(raw, key));
    return withCustomerWrite(this.database, user, { organizationHeader, resource: 'announcements' }, async (tx, scope) => {
      requireOwner(scope);
      const { organizationId } = scope;
      const values = input.value();
      const [actor] = await tx.select({ id: staffMemberships.id }).from(staffMemberships).where(and(
        eq(staffMemberships.organizationId, organizationId), eq(staffMemberships.authUserId, user.id),
        isNull(staffMemberships.revokedAt),
      ));
      if (!actor) throw new CustomerDomainError('FORBIDDEN');
      const [previous] = await tx.select({ id: announcements.id, createdBy: announcements.createdBy, title: announcements.title, body: announcements.body }).from(announcements).where(and(
        eq(announcements.organizationId, organizationId), eq(announcements.publicationKey, values.publicationKey),
      ));
      if (previous) {
        if (previous.createdBy !== actor.id || previous.title !== values.title || previous.body !== values.body)
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        return { id: previous.id };
      }
      const [inserted] = await tx.execute(sql`
        INSERT INTO app.announcements (organization_id, created_by, title, body, publication_key)
        VALUES (${organizationId}, ${actor.id}, ${values.title}, ${values.body}, ${values.publicationKey})
        RETURNING id
      `);
      const id = inserted?.['id'];
      if (typeof id !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
      await this.audit.record(tx, { actorAuthUserId: user.id, organizationId, resourceType: 'announcement',
        resourceId: id, eventType: 'announcement.published' });
      return { id };
    }, input.validate);
  }

  @CredentialGateInTransaction()
  @Post(':id/withdraw')
  @HttpCode(200)
  withdraw(@CurrentUser() user: AuthenticatedUser, @Headers('x-organization-id') organizationHeader: unknown,
    @Param('id') rawId: unknown, @Body() raw: unknown) {
    const input = deferredInput(() => {
      if (bodyRecord(raw, ['confirm']).confirm !== true) invalidRequest();
      return uuid(rawId);
    });
    return withCustomerWrite(this.database, user, { organizationHeader, resource: 'announcements' }, async (tx, scope) => {
      requireOwner(scope);
      const { organizationId } = scope;
      const id = input.value();
      const target = and(eq(announcements.organizationId, organizationId), eq(announcements.id, id));
      const [row] = await tx.update(announcements).set({ withdrawnAt: sql`now()` })
        .where(and(target, isNull(announcements.withdrawnAt))).returning({ id: announcements.id });
      if (!row) {
        const [existing] = await tx.select({ id: announcements.id }).from(announcements).where(target);
        if (!existing) throw new CustomerDomainError('NOT_FOUND');
        return existing;
      }
      await this.audit.record(tx, { actorAuthUserId: user.id, organizationId, resourceType: 'announcement',
        resourceId: id, eventType: 'announcement.withdrawn' });
      return row;
    }, input.validate);
  }
}
