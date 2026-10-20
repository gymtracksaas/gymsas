import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService } from '../database/database.service.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { MembershipPlanQuery } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, type Page, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import { literalSearchPattern } from '../customer-domain/validation/query.js';

/**
 * `plans.read` is the GYM-91 binding for membership plans. Both Plan reads are
 * organisation-wide, so the action is declared without a site: a custom role
 * that grants `plans.read` reads its own organization's plans whether or not it
 * holds a site assignment, exactly like a legacy Manager today. Requiring an
 * assigned site here would silently narrow an organisation-scoped permission.
 *
 * The write routes deliberately declare no action. `plans.create`/`plans.update`
 * are Owner-locked and not storable on a custom role, so leaving them undeclared
 * keeps the existing Owner-only rule as the single control.
 *
 * The rollout state is injected; its default (direct construction) is the
 * disabled state, so a custom role is denied unless a deployment has explicitly
 * activated `plans.read`.
 */

@Injectable()
export class MembershipPlansReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async list(user: AuthenticatedUser, organizationId: string, query: MembershipPlanQuery): Promise<Page<MembershipPlan>> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId, resource: 'membership-plans',
      permission: 'plans.read', rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const predicates: SQL[] = [customerPredicate(scope, membershipPlans)];
      if (query.isActive !== undefined) predicates.push(eq(membershipPlans.isActive, query.isActive));
      if (query.q !== undefined) {
        const pattern = literalSearchPattern(query.q);
        predicates.push(sql`${membershipPlans.name} ILIKE ${pattern} ESCAPE '!'`);
      }
      const rows = await tx.select().from(membershipPlans).where(and(...predicates))
        .orderBy(desc(membershipPlans.createdAt), desc(membershipPlans.id))
        .limit(query.limit + 1).offset(query.offset);
      return { items: rows.slice(0, query.limit).map(toMembershipPlan), limit: query.limit,
        offset: query.offset, hasMore: rows.length > query.limit };
    });
  }

  async get(user: AuthenticatedUser, organizationId: string, planId: string): Promise<MembershipPlan> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId, resource: 'membership-plans',
      permission: 'plans.read', rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const [row] = await tx.select().from(membershipPlans).where(and(
        customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId),
      ));
      if (!row) throw new CustomerDomainError('NOT_FOUND');
      return toMembershipPlan(row);
    });
  }
}
