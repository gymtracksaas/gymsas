import type { ConfigService } from '@nestjs/config';
import { and, eq, isNotNull, isNull, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { type Member, toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { customerPredicate, deferredInput, withCustomerWrite, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import { boolean, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import { recordCommands, replay } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';

export function memberArchived(archived: boolean): SQL {
  return archived ? isNotNull(customers.archivedAt) : isNull(customers.archivedAt);
}

export function outsideArchives(scope: CustomerScope, memberId: AnyColumn): SQL {
  return sql`${memberId} NOT IN (
    SELECT archived.id FROM app.customers AS archived
    WHERE archived.organization_id = ${scope.organizationId} AND archived.archived_at IS NOT NULL
  )`;
}

const refusals = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  invalid: 'VALIDATION_ERROR',
  not_found: 'NOT_FOUND',
  running_membership: 'MEMBERSHIP_STILL_RUNNING',
} as const satisfies Record<string, CustomerErrorCode>;

type ArchiveState = 'changed' | 'unchanged' | keyof typeof refusals;

function archiveInput(value: unknown, archived: boolean): boolean {
  const body = bodyRecord(value ?? {}, archived ? ['confirmsRunningMembership'] : []);
  return body.confirmsRunningMembership === undefined ? false : boolean(body.confirmsRunningMembership);
}

export async function setMemberArchived(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  request: { organizationHeader: unknown; memberId: unknown; key: unknown; body: unknown; archived: boolean },
  config?: ConfigService,
): Promise<Member> {
  const { archived } = request;
  const deferred = deferredInput(() => ({
    memberId: uuid(request.memberId),
    key: idempotencyKey(request.key),
    confirmsRunningMembership: archiveInput(request.body, archived),
  }));
  try {
    return await withCustomerWrite(database, user, {
      organizationHeader: request.organizationHeader, resource: 'members',
      permission: 'members.archive',
      alsoRequire: 'members.read',
      rbacRollout,
    }, async (tx, scope) => {
      if (scope.role === 'manager') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      const { memberId, key, confirmsRunningMembership } = deferred.value();
      const command = {
        organizationId: scope.organizationId, actorAuthUserId: user.id,
        operation: archived ? 'member.archived' : 'member.returned', key,
      };
      const { resourceId, hash } = await replay(tx, command, { memberId });
      let changed = false;
      if (resourceId === undefined) {
        const [row] = await tx.execute<{ state: ArchiveState }>(sql`
          SELECT private.set_member_archived(${scope.organizationId}::uuid, ${memberId}::uuid,
            ${archived}::boolean, ${confirmsRunningMembership}::boolean) AS state
        `);
        if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
        if (row.state !== 'changed' && row.state !== 'unchanged') throw new CustomerDomainError(refusals[row.state]);
        changed = row.state === 'changed';
      }
      const [member] = await tx.select().from(customers)
        .where(and(eq(customers.id, memberId), customerPredicate(scope, customers)));
      if (!member) throw new CustomerDomainError('NOT_FOUND');
      if (changed) {
        await recordCommands(tx, [{
          command, hash, resourceType: 'member', resourceId: memberId,
          history: { category: 'member', siteId: member.siteId, memberId },
        }]);
        if (!archived) {
          await requeueMembersForAutoArchive(tx, config, scope.organizationId, [memberId]);
        }
      }
      return toMember(member);
    }, deferred.validate);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}
