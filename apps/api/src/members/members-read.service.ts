import { Injectable } from '@nestjs/common';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { customers } from '../database/schema/customers.schema.js';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import { type Member, type Page, toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { assertCustomerPermission, customerPredicate, readCustomerScope, resolveScope } from '../customer-domain/scope/customer-scope.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import { requireMemberSite } from './member-site-access.js';
import { normalizePhone } from '../customer-domain/validation/phone.js';
import { displayedMemberNumber, literalPrefixPattern, memberCodeTerm, phoneLastDigits } from '../customer-domain/validation/query.js';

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
    database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: MemberQuery },
    budget?: IdentityReadBudget,
  ): Promise<Page<Member>> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, {
          resource: 'members',
          permission: 'members.read',
          ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
        }, false, this.rbacRollout);
        if (query.siteId !== undefined) await requireMemberSite(tx, scope.organizationId, query.siteId);
        await reserveReadStatement(tx, budget);

        const predicates: SQL[] = [customerPredicate(scope, customers)];
        if (query.siteId !== undefined) predicates.push(eq(customers.siteId, query.siteId));
        if (query.status !== undefined) predicates.push(eq(customers.status, query.status));
        if (query.q !== undefined) {
          const pattern = literalPrefixPattern(query.q);
          const memberNumber = displayedMemberNumber(query.q);
          const phone = normalizePhone(query.q);
          const lastDigits = phoneLastDigits(query.q);
          const memberCode = memberCodeTerm(query.q);
          const search = memberNumber === undefined
            ? or(
                sql`${customers.firstName} ILIKE ${pattern} ESCAPE '!'`,
                sql`${customers.lastName} ILIKE ${pattern} ESCAPE '!'`,
                sql`${customers.phone} ILIKE ${pattern} ESCAPE '!'`,
                phone === null ? undefined : eq(customers.phone, phone),
                lastDigits === undefined ? undefined : sql`${customers.phone} LIKE ${`%${lastDigits}`}`,
                memberCode === undefined ? undefined : eq(customers.memberCode, memberCode),
              )
            : eq(customers.memberNumber, memberNumber);
          if (search) predicates.push(search);
        }

        if (query.afterId !== undefined) {
          const anchor = tx.select({ createdAt: customers.createdAt }).from(customers)
            .where(and(...predicates, eq(customers.id, query.afterId)));
          predicates.push(sql`(${customers.createdAt}, ${customers.id}) < ((${anchor}), ${query.afterId}::uuid)`);
        }
        const rows = await tx.select().from(customers).where(and(...predicates))
          .orderBy(desc(customers.createdAt), desc(customers.id))
          .limit(query.limit + 1).offset(query.afterId === undefined ? query.offset : 0);
        const hasMore = rows.length > query.limit;
        return { items: rows.slice(0, query.limit).map(toMember), limit: query.limit, offset: query.offset, hasMore };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async get(user: AuthenticatedUser, organizationId: string, memberId: string): Promise<Member> {
    return this.getForRequest(user, () => ({
      organizationId: organizationHeader(organizationId),
      memberId: uuid(memberId),
    }));
  }

  async getForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; memberId: string },
    budget?: IdentityReadBudget,
  ): Promise<Member> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, memberId } = input();
        return readCustomerScope(tx, user, {
          organizationHeader: organizationId, resource: 'members',
          permission: 'members.read',
          rbacRollout: this.rbacRollout,
        }, async (tx, scope) => {
          await reserveReadStatement(tx, budget);
          const [row] = await tx.select().from(customers).where(and(
            customerPredicate(scope, customers), eq(customers.id, memberId),
          ));
          if (!row) throw new CustomerDomainError('NOT_FOUND');
          return toMember(row);
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
