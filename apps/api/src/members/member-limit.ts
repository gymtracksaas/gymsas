import { sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, type CustomerErrorCode, invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  deferredInput,
  isCustomerPermissionEffective,
  withCustomerRead,
  withCustomerWrite,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseService, DatabaseTransaction, IdentityReadBudget } from '../database/database.service.js';
import { recordCommand, replay } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';

export type MemberLimitThresholdLevel = 80 | 90 | 100 | null;

export function memberLimitThresholdLevel(
  membersUsed: number,
  memberLimit: number | null,
): MemberLimitThresholdLevel {
  if (memberLimit === null || !Number.isInteger(memberLimit) || memberLimit <= 0) return null;
  if (!Number.isInteger(membersUsed) || membersUsed < 0) return null;
  if (membersUsed >= memberLimit) return 100;
  if (membersUsed * 10 >= memberLimit * 9) return 90;
  if (membersUsed * 10 >= memberLimit * 8) return 80;
  return null;
}

export type MemberLimitCandidate = {
  id: string;
  siteId: string;
  siteName: string;
  memberCode: number;
  firstName: string;
  lastName: string;
  lastPaymentDate: string | null;
  dueAmountMinor: string | null;
  hasRunningMembership: boolean;
};

export type MemberLimitCandidatesResponse = {
  planName: string | null;
  memberLimit: number | null;
  membersUsed: number;
  candidates: MemberLimitCandidate[];
};

export type ArchiveMembersBatchResponse = {
  archivedCount: number;
  membersUsed: number;
  memberLimit: number | null;
};

export type MemberLimitAlertResponse = {
  status: 'notified' | 'already_notified';
};

const MAX_CANDIDATES = 50;
const MAX_BATCH_ARCHIVE = 50;

export async function syncMemberLimitThreshold(
  tx: DatabaseTransaction,
  organizationId: string,
): Promise<number> {
  const [row] = await tx.execute<{ added: number }>(sql`
    SELECT private.sync_member_limit_threshold(${organizationId}::uuid) AS added
  `);
  return Number(row?.added ?? 0);
}

type CandidatesRow = {
  planName: string | null;
  memberLimit: number | null;
  membersUsed: number;
  candidates: MemberLimitCandidate[] | null;
};

export async function readMemberLimitCandidates(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  organizationHeader: unknown,
  budget?: IdentityReadBudget,
): Promise<MemberLimitCandidatesResponse> {
  try {
    return await withCustomerRead(database, user, {
      organizationHeader,
      resource: 'members',
      permission: 'members.read',
      rbacRollout,
    }, async (tx, scope) => {
      if (scope.role !== 'owner') {
        throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      }
      const [row] = await tx.execute<CandidatesRow>(sql`
        WITH sub AS (
          SELECT plan_name, member_limit, members_used
          FROM private.owner_gym_subscription(${scope.organizationId}::uuid)
          LIMIT 1
        ), unpaid AS (
          SELECT
            c.id,
            c.site_id AS "siteId",
            s.name AS "siteName",
            c.member_code AS "memberCode",
            c.first_name AS "firstName",
            c.last_name AS "lastName",
            lp.last_payment_at,
            CASE WHEN lp.last_payment_at IS NULL THEN NULL
              ELSE (lp.last_payment_at AT TIME ZONE s.timezone)::date::text
            END AS "lastPaymentDate",
            debt.due_amount_minor::text AS "dueAmountMinor",
            running.has_running AS "hasRunningMembership",
            c.created_at
          FROM app.customers c
          JOIN app.sites s
            ON s.organization_id = c.organization_id
           AND s.id = c.site_id
          LEFT JOIN LATERAL (
            SELECT COALESCE(SUM(mp.price_minor), 0) AS due_amount_minor, COUNT(*) > 0 AS has_debt
            FROM app.membership_periods mp
            WHERE mp.organization_id = c.organization_id
              AND mp.site_id = c.site_id
              AND mp.customer_id = c.id
              AND mp.status = 'expected'
              AND NOT EXISTS (
                SELECT 1 FROM app.period_settlements ps
                WHERE ps.organization_id = mp.organization_id
                  AND ps.membership_period_id = mp.id
              )
          ) debt ON true
          LEFT JOIN LATERAL (
            SELECT EXISTS (
              SELECT 1 FROM app.memberships m
              WHERE m.organization_id = c.organization_id
                AND m.site_id = c.site_id
                AND m.customer_id = c.id
                AND m.status = 'active'
                AND m.end_date >= (statement_timestamp() AT TIME ZONE s.timezone)::date
            ) AS has_running
          ) running ON true
          LEFT JOIN LATERAL (
            SELECT MAX(p.received_at) AS last_payment_at
            FROM app.payments p
            JOIN app.membership_periods mp
              ON mp.organization_id = p.organization_id
             AND mp.id = p.membership_period_id
            WHERE p.organization_id = c.organization_id
              AND mp.customer_id = c.id
              AND NOT EXISTS (
                SELECT 1 FROM app.payment_reversals r
                WHERE r.organization_id = p.organization_id
                  AND r.payment_id = p.id
              )
          ) lp ON true
          WHERE c.organization_id = ${scope.organizationId}::uuid
            AND c.archived_at IS NULL
            AND (debt.has_debt OR NOT running.has_running)
          ORDER BY lp.last_payment_at ASC NULLS FIRST, c.created_at ASC, c.id ASC
          LIMIT ${MAX_CANDIDATES}
        )
        SELECT
          (SELECT plan_name FROM sub) AS "planName",
          (SELECT member_limit FROM sub) AS "memberLimit",
          COALESCE(
            (SELECT members_used FROM sub),
            (SELECT count(*)::int FROM app.customers cu WHERE cu.organization_id = ${scope.organizationId}::uuid AND cu.archived_at IS NULL)
          ) AS "membersUsed",
          COALESCE((
            SELECT jsonb_agg(jsonb_build_object(
              'id', u.id,
              'siteId', u."siteId",
              'siteName', u."siteName",
              'memberCode', u."memberCode",
              'firstName', u."firstName",
              'lastName', u."lastName",
              'lastPaymentDate', u."lastPaymentDate",
              'dueAmountMinor', CASE WHEN u."dueAmountMinor" = '0' THEN NULL ELSE u."dueAmountMinor" END,
              'hasRunningMembership', u."hasRunningMembership"
            ) ORDER BY u.last_payment_at ASC NULLS FIRST, u.created_at ASC, u.id ASC)
            FROM unpaid u
          ), '[]'::jsonb) AS candidates
      `);
      if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
      return {
        planName: row.planName ?? null,
        memberLimit: row.memberLimit === null || row.memberLimit === undefined ? null : Number(row.memberLimit),
        membersUsed: Number(row.membersUsed ?? 0),
        candidates: Array.isArray(row.candidates) ? row.candidates : [],
      };
    }, undefined, budget);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}

function parseBatchMemberIds(value: unknown): string[] {
  const body = bodyRecord(value, ['memberIds']);
  if (!Array.isArray(body.memberIds) || body.memberIds.length === 0 || body.memberIds.length > MAX_BATCH_ARCHIVE) {
    invalidRequest();
  }
  const seen = new Set<string>();
  const ids: string[] = [];
  for (const item of body.memberIds) {
    const id = uuid(item);
    if (!seen.has(id)) {
      seen.add(id);
      ids.push(id);
    }
  }
  if (ids.length === 0 || ids.length > MAX_BATCH_ARCHIVE) invalidRequest();
  return ids;
}

const batchRefusals = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  invalid: 'VALIDATION_ERROR',
} as const satisfies Record<string, CustomerErrorCode>;

type BatchArchiveState = 'archived' | keyof typeof batchRefusals;

type BatchArchiveRow = {
  state: BatchArchiveState;
  archivedCount: number;
  membersUsed: number | null;
  memberLimit: number | null;
};

export async function archiveMembersBatch(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  request: { organizationHeader: unknown; key: unknown; body: unknown },
): Promise<ArchiveMembersBatchResponse> {
  const deferred = deferredInput(() => ({
    key: idempotencyKey(request.key),
    memberIds: parseBatchMemberIds(request.body),
  }));
  try {
    return await withCustomerWrite(database, user, {
      organizationHeader: request.organizationHeader,
      resource: 'members',
      permission: 'members.archive',
      alsoRequire: 'members.read',
      rbacRollout,
    }, async (tx, scope) => {
      if (scope.role !== 'owner') {
        throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      }
      const { key, memberIds } = deferred.value();
      const sortedIds = [...memberIds].sort();
      const command = {
        organizationId: scope.organizationId,
        actorAuthUserId: user.id,
        operation: 'member.archive_batch',
        key,
      };
      const { resourceId, hash } = await replay(tx, command, { memberIds: sortedIds });
      if (resourceId !== undefined) {
        const [counts] = await tx.execute<{ membersUsed: number; memberLimit: number | null }>(sql`
          SELECT
            COALESCE(
              (SELECT members_used FROM private.owner_gym_subscription(${scope.organizationId}::uuid) LIMIT 1),
              (SELECT count(*)::int FROM app.customers cu WHERE cu.organization_id = ${scope.organizationId}::uuid AND cu.archived_at IS NULL)
            ) AS "membersUsed",
            (SELECT member_limit FROM private.owner_gym_subscription(${scope.organizationId}::uuid) LIMIT 1) AS "memberLimit"
        `);
        return {
          archivedCount: sortedIds.length,
          membersUsed: Number(counts?.membersUsed ?? 0),
          memberLimit: counts?.memberLimit === null || counts?.memberLimit === undefined ? null : Number(counts.memberLimit),
        };
      }
      const [row] = await tx.execute<BatchArchiveRow>(sql`
        SELECT
          state,
          archived_count AS "archivedCount",
          members_used AS "membersUsed",
          member_limit AS "memberLimit"
        FROM private.owner_archive_members_batch(
          ${scope.organizationId}::uuid,
          string_to_array(${sortedIds.join(',')}::text, ',')::uuid[]
        )
      `);
      if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
      if (row.state !== 'archived') {
        throw new CustomerDomainError(batchRefusals[row.state]);
      }
      await recordCommand(tx, command, hash, 'organization', scope.organizationId);
      return {
        archivedCount: Number(row.archivedCount ?? 0),
        membersUsed: Number(row.membersUsed ?? 0),
        memberLimit: row.memberLimit === null || row.memberLimit === undefined ? null : Number(row.memberLimit),
      };
    }, deferred.validate);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}

const alertRefusals = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_at_limit: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

type LimitAlertState = 'notified' | 'already_notified' | keyof typeof alertRefusals;

export async function notifyOwnerLimitReached(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  organizationHeader: unknown,
  body: unknown,
): Promise<MemberLimitAlertResponse> {
  const deferred = deferredInput(() => ({
    siteId: uuid(bodyRecord(body, ['siteId']).siteId),
  }));
  try {
    return await withCustomerWrite(database, user, {
      organizationHeader,
      resource: 'members',
      permission: 'members.read',
      rbacRollout,
      resolveSiteId: () => deferred.value().siteId,
    }, async (tx, scope) => {
      const { siteId } = deferred.value();
      const allowed = scope.role === 'owner'
        || scope.role === 'manager'
        || isCustomerPermissionEffective(scope, { resource: 'members', permission: 'members.create', siteId }, rbacRollout)
        || isCustomerPermissionEffective(scope, { resource: 'members', permission: 'members.archive', siteId }, rbacRollout);
      if (!allowed) {
        throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      }
      const [row] = await tx.execute<{ state: LimitAlertState }>(sql`
        SELECT private.notify_owner_member_limit_reached(
          ${scope.organizationId}::uuid,
          ${siteId}::uuid
        ) AS state
      `);
      if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
      if (row.state !== 'notified' && row.state !== 'already_notified') {
        throw new CustomerDomainError(alertRefusals[row.state]);
      }
      return { status: row.state };
    }, deferred.validate);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}
