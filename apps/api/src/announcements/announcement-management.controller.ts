import { Body, Controller, Get, Headers, HttpCode, Param, Post, Req, Res } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import type { Request, Response } from 'express';
import { boundedRead } from '../database/read-budget.js';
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
import { sites, staffMemberships, staffRoles } from '../database/schema/index.js';

function requireOwner(scope: CustomerScope) {
  if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
  if (scope.organizationStatus !== 'active') throw new CustomerDomainError('ORGANIZATION_NOT_ACTIVE');
}

const audience = {
  expiresAt: announcements.expiresAt,
  siteIds: sql<string[] | null>`CASE WHEN ${announcements.targeted} THEN to_jsonb(ARRAY(
    SELECT s.site_id FROM app.announcement_sites s
    WHERE s.organization_id = announcements.organization_id AND s.announcement_id = announcements.id
    ORDER BY s.site_id
  )) END`,
  roleIds: sql<string[] | null>`CASE WHEN ${announcements.targetedRoles} THEN to_jsonb(ARRAY(
    SELECT coalesce(r.role, r.custom_role_id::text) FROM app.announcement_roles r
    WHERE r.organization_id = announcements.organization_id AND r.announcement_id = announcements.id
    ORDER BY coalesce(r.role, r.custom_role_id::text)
  )) END`,
};

function expiration(value: unknown) {
  if (value === undefined || value === null) return null;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/.test(value)
    || !Number.isFinite(Date.parse(value)) || new Date(value).toISOString() !== value) invalidRequest();
  return value;
}

function publication(raw: unknown, key: unknown) {
  const input = bodyRecord(raw, ['title', 'body', 'siteIds', 'roleIds', 'expiresAt', 'priority']);
  const title = trimmedText(input.title, 150);
  const body = trimmedText(input.body, 4000);
  if (title.includes('\0') || body.includes('\0')) invalidRequest();
  const priority = input.priority === undefined ? 'normal' : input.priority;
  if (priority !== 'normal' && priority !== 'important') invalidRequest();
  const ids = input.siteIds;
  if (ids != null && (!Array.isArray(ids) || !ids.length || ids.length > 100)) invalidRequest();
  const siteIds = ids == null ? null : ids.map(uuid).sort();
  if (siteIds && new Set(siteIds).size !== siteIds.length) invalidRequest();
  const rawRoleIds = input.roleIds;
  if (rawRoleIds != null && (!Array.isArray(rawRoleIds) || !rawRoleIds.length)) invalidRequest();
  const roleIds: string[] | null = rawRoleIds == null ? null : rawRoleIds.map((value: unknown): string => {
    if (value === 'owner' || value === 'manager') return value;
    return uuid(value);
  }).sort((left, right) => left.localeCompare(right));
  if (roleIds && new Set(roleIds).size !== roleIds.length) invalidRequest();
  return { title, body, priority, siteIds, roleIds, expiresAt: expiration(input.expiresAt), publicationKey: uuid(key) };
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
        const { id, title, body, publishedAt, withdrawnAt } = announcements;
        const rows = await db.select({ id, title, body, publishedAt, withdrawnAt, priority: announcements.priority, ...audience,
          expired: sql<boolean>`coalesce(${announcements.expiresAt} <= now(), false)`,
        }).from(announcements)
          .where(eq(announcements.organizationId, scope.organizationId))
          .orderBy(desc(publishedAt), desc(id)).limit(limit + 1).offset(offset);
        const customRoles = await db.select({ id: staffRoles.id, name: staffRoles.name }).from(staffRoles)
          .where(eq(staffRoles.organizationId, scope.organizationId)).orderBy(staffRoles.name, staffRoles.id);
        return { items: rows.slice(0, limit).map(row => ({
          ...row, expiresAt: row.expiresAt?.toISOString() ?? null, publishedAt: row.publishedAt.toISOString(), withdrawnAt: row.withdrawnAt?.toISOString() ?? null,
        })), roles: [{ id: 'owner', name: 'Owner' }, { id: 'manager', name: 'Manager' }, ...customRoles], limit, offset, hasMore: rows.length > limit };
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
        eq(staffMemberships.role, 'owner'), isNull(staffMemberships.customRoleId),
        isNull(staffMemberships.revokedAt),
      )))[0]?.id;
      if (!actorId) throw new CustomerDomainError('FORBIDDEN');
      const [previous] = await tx.select({ id: announcements.id, createdBy: announcements.createdBy, title: announcements.title, body: announcements.body, priority: announcements.priority, ...audience }).from(announcements).where(and(
        eq(announcements.organizationId, organizationId), eq(announcements.publicationKey, values.publicationKey),
      ));
      if (previous) {
        if (previous.createdBy !== actorId || previous.title !== values.title || previous.body !== values.body
          || previous.priority !== values.priority
          || (previous.expiresAt?.toISOString() ?? null) !== values.expiresAt
          || JSON.stringify(previous.siteIds) !== JSON.stringify(values.siteIds)
          || JSON.stringify(previous.roleIds) !== JSON.stringify(values.roleIds))
          throw new CustomerDomainError('BUSINESS_CONFLICT');
        return { id: previous.id };
      }
      const { siteIds, roleIds, expiresAt } = values;
      if (siteIds) {
        const selected = await tx.select({ id: sites.id }).from(sites)
          .where(and(eq(sites.organizationId, organizationId), inArray(sites.id, siteIds)));
        if (selected.length !== siteIds.length) invalidRequest();
      }
      if (roleIds) {
        const customRoleIds = roleIds.filter((id): id is string => id !== 'owner' && id !== 'manager');
        if (customRoleIds.length) {
          const selected = await tx.select({ id: staffRoles.id }).from(staffRoles)
            .where(and(eq(staffRoles.organizationId, organizationId), inArray(staffRoles.id, customRoleIds)));
          if (selected.length !== customRoleIds.length) invalidRequest();
        }
      }
      const [inserted] = await tx.execute(sql`
        INSERT INTO app.announcements (organization_id, created_by, title, body, priority, publication_key, targeted, targeted_roles, expires_at)
        SELECT ${organizationId}, ${actorId}, ${values.title}, ${values.body}, ${values.priority}, ${values.publicationKey}, ${siteIds !== null}, ${roleIds !== null}, ${expiresAt}::timestamptz
        WHERE ${expiresAt}::timestamptz IS NULL OR ${expiresAt}::timestamptz > now()
        RETURNING id
      `);
      if (!inserted) invalidRequest();
      const id = inserted['id'];
      if (typeof id !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
      if (siteIds) {
        await tx.execute(sql`INSERT INTO app.announcement_sites (organization_id, announcement_id, site_id)
          VALUES ${sql.join(siteIds.map(siteId => sql`(${organizationId}, ${id}, ${siteId})`), sql`, `)}`);
      }
      if (roleIds) {
        const targets = roleIds.map(roleId => {
          const role = roleId === 'owner' || roleId === 'manager' ? roleId : null;
          return sql`(${organizationId}, ${id}, ${role}, ${role === null ? roleId : null})`;
        });
        await tx.execute(sql`INSERT INTO app.announcement_roles (organization_id, announcement_id, role, custom_role_id)
          VALUES ${sql.join(targets, sql`, `)}`);
      }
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
