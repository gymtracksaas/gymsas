import { Injectable } from '@nestjs/common';
import { and, desc, eq, type SQL } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { MembershipQuery } from '../customer-domain/contracts/requests.js';
import {
  type Membership,
  type Page,
  toMembership,
} from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  customerPredicate,
  withCustomerRead,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService } from '../database/database.service.js';
import {
  customers,
  memberships,
} from '../database/schema/index.js';

@Injectable()
export class MembershipsReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(
    user: AuthenticatedUser,
    organizationId: string,
    query: MembershipQuery,
  ): Promise<Page<Membership>> {
    return withCustomerRead(
      this.database,
      user,
      {
        organizationHeader: organizationId,
        resource: 'memberships',
        siteId: query.siteId,
      },
      async (tx, scope) => {
        if (query.memberId !== undefined) {
          const [member] = await tx
            .select({
              id: customers.id,
              siteId: customers.siteId,
            })
            .from(customers)
            .where(
              and(
                customerPredicate(scope, customers),
                eq(customers.id, query.memberId),
              ),
            );

          if (!member) {
            throw new CustomerDomainError('NOT_FOUND');
          }
        }

        const predicates: SQL[] = [
          customerPredicate(scope, memberships),
        ];

        if (query.siteId !== undefined) {
          predicates.push(eq(memberships.siteId, query.siteId));
        }

        if (query.memberId !== undefined) {
          predicates.push(eq(memberships.customerId, query.memberId));
        }

        if (query.status !== undefined) {
          predicates.push(eq(memberships.status, query.status));
        }

        const rows = await tx
          .select()
          .from(memberships)
          .where(and(...predicates))
          .orderBy(
            desc(memberships.createdAt),
            desc(memberships.id),
          )
          .limit(query.limit + 1)
          .offset(query.offset);

        return {
          items: rows.slice(0, query.limit).map(toMembership),
          limit: query.limit,
          offset: query.offset,
          hasMore: rows.length > query.limit,
        };
      },
    );
  }

  async get(
    user: AuthenticatedUser,
    organizationId: string,
    membershipId: string,
  ): Promise<Membership> {
    return withCustomerRead(
      this.database,
      user,
      {
        organizationHeader: organizationId,
        resource: 'memberships',
      },
      async (tx, scope) => {
        const [row] = await tx
          .select()
          .from(memberships)
          .where(
            and(
              customerPredicate(scope, memberships),
              eq(memberships.id, membershipId),
            ),
          );

        if (!row) {
          throw new CustomerDomainError('NOT_FOUND');
        }

        return toMembership(row);
      },
    );
  }
}