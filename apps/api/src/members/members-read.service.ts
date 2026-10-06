import { Injectable } from '@nestjs/common';
import { and, desc, eq, or, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { DatabaseService } from '../database/database.service.js';
import { customers } from '../database/schema/customers.schema.js';
import type { MemberQuery } from '../customer-domain/contracts/requests.js';
import { type Member, type Page, toMember } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, withCustomerRead } from '../customer-domain/scope/customer-scope.js';
import { requireMemberSite } from './member-site-access.js';
import { literalSearchPattern } from '../customer-domain/validation/query.js';

@Injectable()
export class MembersReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(user: AuthenticatedUser, organizationId: string, query: MemberQuery): Promise<Page<Member>> {
    return withCustomerRead(this.database, user, {
      organizationHeader: organizationId,
      resource: 'members',
      ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
    }, async (tx, scope) => {
      if (query.siteId !== undefined) await requireMemberSite(tx, scope.organizationId, query.siteId);

      const predicates: SQL[] = [customerPredicate(scope, customers)];
      if (query.siteId !== undefined) predicates.push(eq(customers.siteId, query.siteId));
      if (query.status !== undefined) predicates.push(eq(customers.status, query.status));
      if (query.q !== undefined) {
        const pattern = literalSearchPattern(query.q);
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
    }, async (tx, scope) => {
      const [row] = await tx.select().from(customers).where(and(
        customerPredicate(scope, customers), eq(customers.id, memberId),
      ));
      if (!row) throw new CustomerDomainError('NOT_FOUND');
      return toMember(row);
    });
  }
}
