import { Injectable } from '@nestjs/common';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { MembershipPlanQuery } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, type Page, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import { literalSearchPattern } from '../customer-domain/validation/query.js';

@Injectable()
export class MembershipPlansReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(user: AuthenticatedUser, organizationId: string, query: MembershipPlanQuery): Promise<Page<MembershipPlan>> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId, resource: 'membership-plans',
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
    }, async (tx, scope) => {
      const [row] = await tx.select().from(membershipPlans).where(and(
        customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId),
      ));
      if (!row) throw new CustomerDomainError('NOT_FOUND');
      return toMembershipPlan(row);
    });
  }
}
