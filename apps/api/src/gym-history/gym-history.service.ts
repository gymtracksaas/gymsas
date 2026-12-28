import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { resolveScope } from '../customer-domain/scope/customer-scope.js';
import type { DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import { historyEntry, type HistoryPerson, type HistoryRow } from './gym-history.mapper.js';
import type { HistoryMember, HistoryQuery } from './gym-history.query.js';

const staffName = (alias: 'actor' | 'target_staff' | 'membership') => {
  const staff = sql.identifier(alias);
  return sql`COALESCE(NULLIF(btrim(${staff}.display_name), ''), ${staff}.contact_email)`;
};

function memberFilter(organizationId: string, member: HistoryMember): SQL {
  if ('number' in member) {
    return sql`event.member_id = (
      SELECT customer.id FROM app.customers AS customer
      WHERE customer.organization_id = ${organizationId}::uuid
        AND customer.member_number = ${member.number.toString()}::bigint
    )`;
  }
  return sql`event.member_id = (SELECT COALESCE((
      SELECT customer.id FROM app.customers AS customer
      WHERE customer.organization_id = ${organizationId}::uuid AND customer.member_code = ${member.code}::integer
    ), (
      SELECT recorded.member_id FROM private.audit_events AS recorded
      WHERE recorded.organization_id = ${organizationId}::uuid AND recorded.member_code = ${member.code}::integer
        AND recorded.history_category IS NOT NULL
      LIMIT 1
    )))`;
}

function historyFilters(organizationId: string, query: HistoryQuery): SQL {
  const cursorId = query.beforeId ?? query.afterId;
  const filters: SQL[] = [
    sql`event.organization_id = ${organizationId}::uuid`,
    sql`event.history_category IS NOT NULL`,
  ];
  if (query.siteId) filters.push(sql`event.site_id = ${query.siteId}::uuid`);
  if (query.actorAuthUserId) filters.push(sql`event.actor_auth_user_id = ${query.actorAuthUserId}::uuid`);
  if (query.category) filters.push(sql`event.history_category = ${query.category}`);
  if (query.from) filters.push(sql`event.created_at >= (${query.from}::date::timestamp AT TIME ZONE 'Africa/Casablanca')`);
  if (query.to) filters.push(sql`event.created_at < ((${query.to}::date + 1)::timestamp AT TIME ZONE 'Africa/Casablanca')`);
  if (query.member) filters.push(memberFilter(organizationId, query.member));
  if (cursorId) {
    filters.push(sql`(event.created_at, event.id) ${query.beforeId ? sql`>` : sql`<`} (
      SELECT anchor.created_at, anchor.id FROM private.audit_events AS anchor
      WHERE anchor.organization_id = ${organizationId}::uuid AND anchor.id = ${cursorId}::uuid
        AND anchor.history_category IS NOT NULL
    )`);
  }
  return sql.join(filters, sql` AND `);
}

export function historyPageSql(organizationId: string, query: HistoryQuery): SQL {
  const direction = query.beforeId ? sql`ASC` : sql`DESC`;
  return sql`
    SELECT page.id, page.event_type AS action, page.history_category AS category,
      to_char(page.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"') AS "createdAt",
      page.site_id AS "siteId", page.actor_auth_user_id AS "actorAuthUserId",
      ${staffName('actor')} AS "actorName", actor.id IS NOT NULL AS "actorKnown",
      page.resource_type AS "resourceType", page.resource_id AS "resourceId", page.metadata,
      personal.personal_values AS personal,
      page.member_id AS "memberId", page.member_code AS "memberCode",
      member.member_code AS "liveMemberCode", member.id IS NOT NULL AS "memberAvailable",
      member.first_name || ' ' || member.last_name AS "memberName",
      CASE page.resource_type
        WHEN 'member' THEN member.first_name || ' ' || member.last_name
        WHEN 'staff_membership' THEN ${staffName('target_staff')}
        WHEN 'staff_role' THEN target_role.name
        WHEN 'membership_plan' THEN target_plan.name
        WHEN 'site' THEN target_site.name
      END AS "targetName"
    FROM (
      SELECT event.id, event.event_type, event.actor_auth_user_id, event.organization_id, event.resource_type,
        event.resource_id, event.metadata, event.created_at, event.history_category, event.site_id,
        event.member_id, event.member_code
      FROM private.audit_events AS event
      WHERE ${historyFilters(organizationId, query)}
      ORDER BY event.created_at ${direction}, event.id ${direction}
      LIMIT ${query.limit + 1}
    ) AS page
    LEFT JOIN private.audit_event_personal_values AS personal
      ON personal.event_id = page.id AND personal.organization_id = page.organization_id
    LEFT JOIN app.customers AS member
      ON member.organization_id = page.organization_id AND member.id = page.member_id
    LEFT JOIN LATERAL (
      SELECT membership.id, membership.display_name, membership.contact_email
      FROM app.staff_memberships AS membership
      WHERE membership.organization_id = page.organization_id
        AND membership.auth_user_id = page.actor_auth_user_id
      ORDER BY (membership.revoked_at IS NULL) DESC, membership.created_at DESC, membership.id DESC
      LIMIT 1
    ) AS actor ON true
    LEFT JOIN app.staff_memberships AS target_staff
      ON page.resource_type = 'staff_membership'
      AND target_staff.organization_id = page.organization_id AND target_staff.id = page.resource_id
    LEFT JOIN app.staff_roles AS target_role
      ON page.resource_type = 'staff_role'
      AND target_role.organization_id = page.organization_id AND target_role.id = page.resource_id
    LEFT JOIN app.membership_plans AS target_plan
      ON page.resource_type = 'membership_plan'
      AND target_plan.organization_id = page.organization_id AND target_plan.id = page.resource_id
    LEFT JOIN app.sites AS target_site
      ON page.resource_type = 'site'
      AND target_site.organization_id = page.organization_id AND target_site.id = page.resource_id
    ORDER BY page.created_at DESC, page.id DESC`;
}

async function historyActor(
  tx: DatabaseTransaction,
  organizationId: string,
  authUserId: string,
): Promise<HistoryPerson | null> {
  const [person] = await tx.execute<{ name: string | null }>(sql`
    SELECT ${staffName('membership')} AS name
    FROM app.staff_memberships AS membership
    WHERE membership.organization_id = ${organizationId}::uuid AND membership.auth_user_id = ${authUserId}::uuid
    ORDER BY (membership.revoked_at IS NULL) DESC, membership.created_at DESC, membership.id DESC
    LIMIT 1`);
  return person ? { authUserId, name: person.name } : null;
}

function historyPage(rows: readonly HistoryRow[], query: HistoryQuery) {
  const extra = rows.length > query.limit;
  const kept = query.beforeId && extra ? rows.slice(1) : rows.slice(0, query.limit);
  return {
    items: kept.flatMap((row) => historyEntry(row) ?? []),
    hasNewer: query.beforeId ? extra : query.afterId !== undefined && rows.length > 0,
    hasOlder: query.beforeId ? rows.length > 0 : extra,
  };
}

@Injectable()
export class GymHistoryService {
  constructor(private readonly credentialGate: CredentialGateService) {}

  async list(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: HistoryQuery },
    budget?: IdentityReadBudget,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        await runObservedDatabaseTransaction('staff_admin_scope_bind', async () => bindStaffAdminScope(tx, scope));
        await reserveReadStatement(tx, budget);
        const rows = await runObservedDatabaseTransaction('gym_history_page', async () =>
          tx.execute<HistoryRow>(historyPageSql(scope.organizationId, query)),
        );
        const page = historyPage(rows, query);
        const authUserId = query.actorAuthUserId;
        if (authUserId === undefined) return page;
        const [first] = rows;
        if (first) {
          return { ...page, selectedActor: first.actorKnown ? { authUserId, name: first.actorName } : null };
        }
        await reserveReadStatement(tx, budget);
        const selectedActor = await runObservedDatabaseTransaction('gym_history_actor_fallback', async () =>
          historyActor(tx, scope.organizationId, authUserId),
        );
        return { ...page, selectedActor };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
