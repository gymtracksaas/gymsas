import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, invalidRequest, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  customerPredicate,
  deferredInput,
  withCustomerRead,
  withCustomerWrite,
} from '../customer-domain/scope/customer-scope.js';
import { coverageAssignInput, coveragePreviewInput } from '../customer-domain/validation/resources.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { customers } from '../database/schema/index.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import { memberArchived } from '../members/member-archive.js';
import { memberSearch } from '../members/member-search.js';
import { noMembershipPredicate } from '../members/membership-summary.js';
import { recordCommands, replay } from '../payments/idempotency.js';
import { idempotencyKey } from '../payments/validation.js';

const MAX_COVERAGE_BATCH = 500;

type CoverageRefusalState = 'denied' | 'inactive' | 'not_found' | 'plan_inactive' | 'past_date' | 'invalid';

type CoverageProtectedMember = {
  id: string;
  memberCode: string;
  fullName: string;
  siteId: string;
  reason: 'archived' | 'inactive' | 'covered';
  coveredUntil: string | null;
};

type CoveragePreviewResult =
  | { state: CoverageRefusalState }
  | {
    state: 'ready';
    selected: number;
    change: string[];
    protected: CoverageProtectedMember[];
    missing: number;
    plan: { id: string; name: string };
    endDate: string;
  };

type CoverageAssignResult =
  | { state: CoverageRefusalState }
  | { state: 'changed'; change: string[]; protected: CoverageProtectedMember[]; missing: number }
  | { state: 'assigned'; count: number; planName: string; siteId: string | null };

const coverageErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_found: 'NOT_FOUND',
  plan_inactive: 'BUSINESS_CONFLICT',
  past_date: 'VALIDATION_ERROR',
  invalid: 'VALIDATION_ERROR',
} as const satisfies Record<CoverageRefusalState, CustomerErrorCode>;

@Injectable()
export class CoverageBatchService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    @Optional() private readonly config?: ConfigService,
  ) {}

  async preview(
    user: AuthenticatedUser,
    request: { organizationHeader: unknown; body: unknown },
    budget?: IdentityReadBudget,
  ) {
    const deferred = deferredInput(() => coveragePreviewInput(request.body));
    try {
      return await withCustomerRead(this.database, user, {
        organizationHeader: request.organizationHeader,
        resource: 'memberships',
        permission: 'memberships.create',
        alsoRequire: 'memberships.read',
        rbacRollout: this.rbacRollout,
      }, async (tx, scope) => {
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        const { planId, endDate, selection } = deferred.value();
        let memberIds: string[];
        if (selection.kind === 'ids') {
          memberIds = selection.memberIds;
        } else {
          const { filter } = selection;
          await reserveReadStatement(tx, budget);
          const predicates: SQL[] = [customerPredicate(scope, customers), memberArchived(false)];
          if (filter.siteId !== undefined) predicates.push(eq(customers.siteId, filter.siteId));
          if (filter.status !== undefined) predicates.push(eq(customers.status, filter.status));
          if (filter.coverage === 'none') predicates.push(noMembershipPredicate());
          const search = filter.q === undefined ? undefined : memberSearch(filter.q);
          if (search !== undefined) predicates.push(search.match);
          const rank = search?.rank;
          const rows = await tx.select({ id: customers.id }).from(customers)
            .where(and(...predicates))
            .orderBy(...(rank === undefined ? [] : [rank]), desc(customers.createdAt), desc(customers.id))
            .limit(MAX_COVERAGE_BATCH + 1);
          if (rows.length > MAX_COVERAGE_BATCH) throw new CustomerDomainError('COVERAGE_BATCH_TOO_LARGE');
          if (rows.length === 0) invalidRequest();
          memberIds = rows.map((row) => row.id);
        }
        await reserveReadStatement(tx, budget);
        const [row] = await tx.execute<{ result: CoveragePreviewResult }>(sql`
          SELECT private.preview_coverage_batch(
            ${scope.organizationId}::uuid,
            ${planId}::uuid,
            ${endDate}::date,
            string_to_array(${memberIds.join(',')}::text, ',')::uuid[]
          ) AS result
        `);
        if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
        const result = row.result;
        if (result.state !== 'ready') throw new CustomerDomainError(coverageErrors[result.state]);
        return {
          selected: result.selected,
          change: result.change,
          protected: result.protected,
          missing: result.missing,
          plan: result.plan,
          endDate: result.endDate,
        };
      }, deferred.validate, budget);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async assign(
    user: AuthenticatedUser,
    request: { organizationHeader: unknown; key: unknown; body: unknown },
  ) {
    const deferred = deferredInput(() => ({
      key: idempotencyKey(request.key),
      ...coverageAssignInput(request.body),
    }));
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: request.organizationHeader,
        resource: 'memberships',
        permission: 'memberships.create',
        alsoRequire: 'memberships.read',
        rbacRollout: this.rbacRollout,
      }, async (tx, scope) => {
        if (scope.role !== 'owner') throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        const { key, planId, endDate, memberIds } = deferred.value();
        const sortedIds = [...memberIds].sort((a, b) => a.localeCompare(b));
        const command = {
          organizationId: scope.organizationId,
          actorAuthUserId: user.id,
          operation: 'membership.coverage_assigned',
          key,
        };
        const { resourceId, hash } = await replay(tx, command, { planId, endDate, memberIds: sortedIds });
        if (resourceId !== undefined) return { state: 'assigned' as const, count: sortedIds.length };
        const [row] = await tx.execute<{ result: CoverageAssignResult }>(sql`
          SELECT private.assign_coverage_batch(
            ${scope.organizationId}::uuid,
            ${planId}::uuid,
            ${endDate}::date,
            string_to_array(${sortedIds.join(',')}::text, ',')::uuid[]
          ) AS result
        `);
        if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
        const result = row.result;
        if (result.state === 'changed') {
          return {
            state: 'changed' as const,
            change: result.change,
            protected: result.protected,
            missing: result.missing,
          };
        }
        if (result.state !== 'assigned') throw new CustomerDomainError(coverageErrors[result.state]);
        await recordCommands(tx, [{
          command,
          hash,
          resourceType: 'membership_plan',
          resourceId: planId,
          metadata: { planName: result.planName, endDate, count: result.count },
          history: result.siteId === null
            ? { category: 'membership' }
            : { category: 'membership', siteId: result.siteId },
        }]);
        await requeueMembersForAutoArchive(tx, this.config, scope.organizationId, sortedIds);
        return { state: 'assigned' as const, count: result.count };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
