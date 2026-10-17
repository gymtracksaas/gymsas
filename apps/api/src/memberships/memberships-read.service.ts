import { Injectable } from '@nestjs/common';
import { and, desc, eq, type SQL } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { MembershipQuery } from '../customer-domain/contracts/requests.js';
import {
  type MembershipWithRelations,
  type Page,
} from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  customerPredicate,
  withCustomerRead,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import {
  customers,
  membershipPlans,
  memberships,
  sites,
} from '../database/schema/index.js';
import type { MembershipRead, MembershipListRead } from '../customer-domain/contracts/membership-validity.js';
import { membershipValiditySelection, toMembershipRead } from './membership-validity.js';

@Injectable()
export class MembershipsReadService {
  constructor(private readonly database: DatabaseService) {}

  async list(
    user: AuthenticatedUser,
    organizationId: string,
    query: MembershipQuery,
  ): Promise<Page<MembershipListRead>> {
    const evaluatedAt = new Date();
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
        const validity = membershipValiditySelection(evaluatedAt);
        if (query.effectiveStatus !== undefined) {
          predicates.push(eq(validity.status, query.effectiveStatus));
        }

        if (query.include === 'relations') {
          return this.listWithRelations(tx, scope, predicates, query, evaluatedAt);
        }

        const rows = await tx
          .select({ membership: memberships, validity })
          .from(memberships)
          .innerJoin(sites, and(eq(sites.id, memberships.siteId), eq(sites.organizationId, memberships.organizationId)))
          .where(and(...predicates))
          .orderBy(
            desc(memberships.createdAt),
            desc(memberships.id),
          )
          .limit(query.limit + 1)
          .offset(query.offset);

        return {
          items: rows.slice(0, query.limit).map((row) => toMembershipRead(row.membership, row.validity, evaluatedAt)),
          limit: query.limit,
          offset: query.offset,
          hasMore: rows.length > query.limit,
        };
      },
    );
  }

  private async listWithRelations(
    tx: DatabaseTransaction,
    scope: Parameters<typeof customerPredicate>[0],
    predicates: SQL[],
    query: MembershipQuery,
    evaluatedAt: Date,
  ): Promise<Page<MembershipRead & MembershipWithRelations>> {
    const rows = await tx.select({
      membership: memberships,
      validity: membershipValiditySelection(evaluatedAt),
      member: { id: customers.id, firstName: customers.firstName, lastName: customers.lastName },
      plan: { id: membershipPlans.id, name: membershipPlans.name },
    })
      .from(memberships)
      .innerJoin(sites, and(eq(sites.id, memberships.siteId), eq(sites.organizationId, memberships.organizationId)))
      .leftJoin(customers, and(
        eq(customers.id, memberships.customerId),
        eq(customers.organizationId, memberships.organizationId),
        eq(customers.siteId, memberships.siteId),
        customerPredicate(scope, customers),
      ))
      .leftJoin(membershipPlans, and(
        eq(membershipPlans.id, memberships.membershipPlanId),
        eq(membershipPlans.organizationId, memberships.organizationId),
        customerPredicate(scope, membershipPlans),
      ))
      .where(and(...predicates))
      .orderBy(desc(memberships.createdAt), desc(memberships.id))
      .limit(query.limit + 1)
      .offset(query.offset);

    return {
      items: rows.slice(0, query.limit).map(({ membership, validity, member, plan }) => ({
        ...toMembershipRead(membership, validity, evaluatedAt), member, plan,
      })),
      limit: query.limit,
      offset: query.offset,
      hasMore: rows.length > query.limit,
    };
  }

  async get(
    user: AuthenticatedUser,
    organizationId: string,
    membershipId: string,
  ): Promise<MembershipRead> {
    const evaluatedAt = new Date();
    return withCustomerRead(
      this.database,
      user,
      {
        organizationHeader: organizationId,
        resource: 'memberships',
      },
      async (tx, scope) => {
        const [row] = await tx
          .select({ membership: memberships, validity: membershipValiditySelection(evaluatedAt) })
          .from(memberships)
          .innerJoin(sites, and(eq(sites.id, memberships.siteId), eq(sites.organizationId, memberships.organizationId)))
          .where(
            and(
              customerPredicate(scope, memberships),
              eq(memberships.id, membershipId),
            ),
          );

        if (!row) {
          throw new CustomerDomainError('NOT_FOUND');
        }

        return toMembershipRead(row.membership, row.validity, evaluatedAt);
      },
    );
  }
}
