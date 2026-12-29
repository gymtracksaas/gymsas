import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type { Member } from '../customer-domain/contracts/resources.js';
import { toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError, invalidRequest, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, customerPredicate, deferredInput, withCustomerWrite } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import { recordCommands, replay } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';

const moveErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  invalid: 'VALIDATION_ERROR',
  not_found: 'NOT_FOUND',
  conflict: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

type MoveResult = { state: 'moved' } | { state: keyof typeof moveErrors };

function moveReason(value: unknown): string | null {
  if (value === undefined || value === null) return null;
  if (typeof value === 'string' && value.trim() === '') return null;
  return trimmedText(value, 500);
}

function moveInput(value: unknown) {
  const body = bodyRecord(value, ['fromSiteId', 'toSiteId', 'reason']);
  required(body, ['fromSiteId', 'toSiteId']);
  const fromSiteId = uuid(body.fromSiteId);
  const toSiteId = uuid(body.toSiteId);
  if (fromSiteId === toSiteId) invalidRequest();
  return { fromSiteId, toSiteId, reason: moveReason(body.reason) };
}

export async function moveMemberSite(
  database: DatabaseService,
  rbacRollout: RbacRolloutState,
  user: AuthenticatedUser,
  request: { organizationHeader: unknown; memberId: unknown; key: unknown; body: unknown },
): Promise<Member> {
  const deferred = deferredInput(() => ({
    memberId: uuid(request.memberId),
    key: idempotencyKey(request.key),
    ...moveInput(request.body),
  }));
  try {
    return await withCustomerWrite(database, user, {
      organizationHeader: request.organizationHeader, resource: 'members',
      permission: 'members.move',
      alsoRequire: 'members.read',
      rbacRollout,
      resolveSiteId: () => deferred.value().fromSiteId,
    }, async (tx, scope) => {
      const { memberId, key, fromSiteId, toSiteId, reason } = deferred.value();
      if (scope.role === 'manager') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
      assertCustomerPermission(scope, {
        resource: 'members', permission: 'members.move', siteId: toSiteId,
      }, true, rbacRollout);

      const command = {
        organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'member.site_moved', key,
      };
      const { resourceId, hash } = await replay(tx, command, { memberId, fromSiteId, toSiteId, reason });
      if (resourceId === undefined) {
        const [row] = await tx.execute<{ result: MoveResult }>(sql`
          SELECT private.move_member_site(${scope.organizationId}::uuid, ${memberId}::uuid,
            ${fromSiteId}::uuid, ${toSiteId}::uuid) AS result
        `);
        if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
        if (row.result.state !== 'moved') throw new CustomerDomainError(moveErrors[row.result.state]);
        const line = { category: 'member' as const, siteId: toSiteId, memberId };
        await recordCommands(tx, [{
          command, hash, resourceType: 'member', resourceId: memberId,
          metadata: { removedSiteIds: [fromSiteId], addedSiteIds: [toSiteId] },
          history: reason === null ? line : { ...line, personal: { reason } },
        }]);
      }
      const [member] = await tx.select().from(customers)
        .where(and(eq(customers.id, memberId), customerPredicate(scope, customers)));
      if (!member) throw new CustomerDomainError('NOT_FOUND');
      return toMember(member);
    }, deferred.validate);
  } catch (error) {
    throw translateCustomerDatabaseError(error);
  }
}
