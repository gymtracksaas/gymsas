import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';
import { AdminAuditService } from '../admin-provisioning/admin-audit.service.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateInService, CredentialGateInTransaction } from '../auth/auth.module.js';
import { CredentialGateService } from '../auth/credential-gate.service.js';
import { CurrentUser } from '../auth/current-user.decorator.js';
import { CustomerDomainHttp } from '../customer-domain/index.js';
import { CustomerDomainError, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { deferredInput, readCustomerScope, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { pagination, queryRecord, rawCustomerQuery } from '../customer-domain/validation/query.js';
import { trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { announcements } from '../database/schema/announcements.schema.js';
import { staffMemberships } from '../database/schema/index.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import {
  audienceFields,
  audienceTargetNames,
  insertAudienceTargets,
  measureAudience,
  publicationAudience,
  recipientsAudience,
} from './announcement-audience.js';
import { announcementReaders, readingCounts } from './announcement-readings.js';

function requireOwner(scope: CustomerScope) {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
}

async function audiencePeople(tx: DatabaseTransaction, scope: CustomerScope, ids: string[]) {
  if (!ids.length) return [];
  return tx.select({ id: staffMemberships.id, name: staffMemberships.displayName, email: staffMemberships.contactEmail })
    .from(staffMemberships)
    .where(and(eq(staffMemberships.organizationId, scope.organizationId), inArray(staffMemberships.id, [...new Set(ids)])))
    .orderBy(staffMemberships.displayName, staffMemberships.id);
}

function expiration(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalidRequest();
  return value;
}

function publication(raw: unknown, key: unknown) {
  const input = bodyRecord(raw, ['title', 'body', 'siteIds', 'audience', 'expiresAt', 'priority']);
  const title = trimmedText(input.title, 150);
  const body = trimmedText(input.body, 4000);
  if (title.includes('\0') || body.includes('\0')) invalidRequest();
  const priority = input.priority === undefined ? 'normal' : input.priority;
  if (priority !== 'normal' && priority !== 'important') invalidRequest();
  return { title, body, priority, audience: publicationAudience(input), expiresAt: expiration(input.expiresAt), publicationKey: uuid(key) };
}

@CustomerDomainHttp()
@Controller('announcements')
export class AnnouncementManagementController {
  constructor(
    private readonly database: DatabaseService,
    private readonly gate: CredentialGateService,
    private readonly audit: AdminAuditService,
  ) {}

  @CredentialGateInService()
  @Get('history')
  history(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.gate.withAllowedIdentityRead(user, tx =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        requireOwner(scope);
        const { offset, limit } = pagination(queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset']));
        await bindStaffAdminScope(db, scope);
        const { id, title, body, publishedAt, withdrawnAt } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, withdrawnAt, priority: announcements.priority,
          expiresAt: announcements.expiresAt, ...audienceFields, targets: audienceTargetNames, readings: readingCounts,
          expired: sql<boolean>`coalesce(${announcements.expiresAt} <= now(), false)`,
        }).from(announcements)
          .where(eq(announcements.organizationId, scope.organizationId))
          .orderBy(desc(publishedAt), desc(id)).limit(limit + 1).offset(offset);
        const page = rows.slice(0, limit);
        const people = await audiencePeople(db, scope, page.flatMap(row => row.audienceKind === 'people' ? row.targetIds : []));
        return { items: page.map(({ audienceKind, targetIds, targets, ...row }) => ({
          ...row, siteIds: audienceKind === 'sites' ? targetIds : null,
          audience: { kind: audienceKind, targets: audienceKind === 'people' ? people.filter(person => targetIds.includes(person.id)) : targets },
          expiresAt: row.expiresAt?.toISOString() ?? null, publishedAt: row.publishedAt.toISOString(), withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
        })), limit, offset, hasMore: rows.length > limit };
      }), budget));
  }

  @CredentialGateInService()
  @Get('recipients')
  recipients(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.gate.withAllowedIdentityRead(user, tx =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        requireOwner(scope);
        const audience = recipientsAudience(rawCustomerQuery(request.originalUrl));
        await bindStaffAdminScope(db, scope);
        return measureAudience(db, scope.organizationId, audience);
      }), budget));
  }

  @CredentialGateInService()
  @Get(':id/readers')
  readers(
    @CurrentUser() user: AuthenticatedUser,
    @Headers('x-organization-id') organizationHeader: unknown,
    @Param('id') rawId: unknown,
    @Req() request: Request,
    @Res({ passthrough: true }) response: Response,
  ) {
    return boundedRead(response, (budget) => this.gate.withAllowedIdentityRead(user, tx =>
      readCustomerScope(tx, user, { organizationHeader, resource: 'announcements' }, async (db, scope) => {
        requireOwner(scope);
        const id = uuid(rawId);
        const page = pagination(queryRecord(rawCustomerQuery(request.originalUrl), ['limit', 'offset']));
        await bindStaffAdminScope(db, scope);
        return announcementReaders(db, scope.organizationId, id, page);
      }), budget));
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
      const actorId = scope.membershipId ?? (await tx.select({ id: staffMemberships.id }).from(staffMemberships).where(and(
        eq(staffMemberships.organizationId, organizationId), eq(staffMemberships.authUserId, user.id),
        isNull(staffMemberships.revokedAt),
      )))[0]?.id;
      if (!actorId) throw new CustomerDomainError('FORBIDDEN');
      const [previous] = await tx.select({ id: announcements.id, createdBy: announcements.createdBy, title: announcements.title, body: announcements.body, priority: announcements.priority, expiresAt: announcements.expiresAt, ...audienceFields }).from(announcements).where(and(
        eq(announcements.organizationId, organizationId), eq(announcements.publicationKey, values.publicationKey),
      ));
      if (previous) {
        if (previous.createdBy !== actorId || previous.title !== values.title || previous.body !== values.body
          || previous.priority !== values.priority
          || (previous.expiresAt?.toISOString() ?? null) !== values.expiresAt
          || previous.audienceKind !== values.audience.kind
          || JSON.stringify(previous.targetIds) !== JSON.stringify(values.audience.ids))
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        return { id: previous.id };
      }
      const { audience, expiresAt } = values;
      if (audience.kind === 'people') await bindStaffAdminScope(tx, scope);
      if (audience.kind !== 'everyone') {
        const { recipients } = await measureAudience(tx, organizationId, audience);
        if (audience.kind === 'people' && !recipients) invalidRequest();
      }
      const audienceKind = audience.kind === 'roles' || audience.kind === 'people' ? audience.kind : null;
      const [inserted] = await tx.execute(sql`
        INSERT INTO app.announcements (organization_id, created_by, title, body, priority, publication_key, targeted, audience_kind, expires_at)
        SELECT ${organizationId}, ${actorId}, ${values.title}, ${values.body}, ${values.priority}, ${values.publicationKey}, ${audience.kind !== 'everyone'}, ${audienceKind}::text, ${expiresAt}::timestamptz
        WHERE ${expiresAt}::timestamptz IS NULL OR ${expiresAt}::timestamptz > now()
        RETURNING id
      `);
      if (!inserted) invalidRequest();
      const id = inserted['id'];
      if (typeof id !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
      await insertAudienceTargets(tx, organizationId, id, audience);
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
