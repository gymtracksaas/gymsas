import { Injectable } from '@nestjs/common';
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import { type Member, type Page, toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import { requireMemberSite } from './member-site-access.js';
import { literalPrefixPattern } from '../customer-domain/validation/query.js';

/**
 * `members.read` is the GYM-81 custom-role canary route binding, completed for
 * writes by GYM-90: every Member route now declares its exact action
 * permission. Sibling customer routes (plans, memberships, financial) still
 * declare none, so a custom role can never reach them until their own domain
 * ticket (GYM-91–93) declares and tests one.
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated `members.read`.
 */
@Injectable()
export class MembersReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async list(user: AuthenticatedUser, organizationId: string, query: MemberQuery): Promise<Page<Member>> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId,
      resource: 'members',
      permission: 'members.read',
      rbacRollout: this.rbacRollout,
      ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
    }, async (tx, scope) => {
      if (query.siteId !== undefined) await requireMemberSite(tx, scope.organizationId, query.siteId);

      const predicates: SQL[] = [customerPredicate(scope, customers)];
      if (query.siteId !== undefined) predicates.push(eq(customers.siteId, query.siteId));
      if (query.status !== undefined) predicates.push(eq(customers.status, query.status));
      if (query.q !== undefined) {
        const pattern = literalPrefixPattern(query.q);
        const search = or(
          sql`${customers.firstName} ILIKE ${pattern} ESCAPE '!'`,
          sql`${customers.lastName} ILIKE ${pattern} ESCAPE '!'`,
          sql`${customers.phone} ILIKE ${pattern} ESCAPE '!'`,
        );
        if (search) predicates.push(search);
      }

      const rows = await tx.select().from(customers).where(and(...predicates))
        .orderBy(desc(customers.createdAt), desc(customers.id))
        .limit(query.limit + 1).offset(query.offset);
      const hasMore = rows.length > query.limit;
      return { items: rows.slice(0, query.limit).map(toMember), limit: query.limit, offset: query.offset, hasMore };
    });
  }

  async get(user: AuthenticatedUser, organizationId: string, memberId: string): Promise<Member> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId, resource: 'members',
      permission: 'members.read',
      rbacRollout: this.rbacRollout,
    }, async (tx, scope) => {
      const [row] = await tx.select().from(customers).where(and(
        customerPredicate(scope, customers), eq(customers.id, memberId),
      ));
      if (!row) throw new CustomerDomainError('NOT_FOUND');
      return toMember(row);
    });
  }
}
