import { HttpException, Injectable } from '@nestjs/common';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { and, desc, eq, sql, type SQL } from 'drizzle-orm';

import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type {
  MembershipDetailQuery,
  MembershipQuery,
} from '../customer-domain/contracts/requests.js';
import {
  type MembershipWithRelations,
  type Page,
} from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import {
  assertCustomerCoGrant,
  assertCustomerPermission,
  resolveScope,
  customerPredicate,
  isCustomerPermissionEffective,
  withCustomerRead,
} from '../customer-domain/scope/customer-scope.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import {
  customers,
  membershipPlans,
  memberships,
  sites,
} from '../database/schema/index.js';
import type {
  MembershipDetailRead,
  MembershipListRead,
  MembershipRead,
  MembershipRelationsRead,
} from '../customer-domain/contracts/membership-validity.js';
import { membershipValiditySelection, toMembershipRead } from './membership-validity.js';

/**
 * `memberships.read` is the GYM-92 binding for the Membership read routes.
 *
 * Both reads are site-scoped: a custom role sees the memberships of the sites
 * it is assigned to, exactly like a legacy Manager, and nothing else. The
 * rollout state is injected; its default (used by direct construction) is the
 * disabled state, so a custom role is denied unless a deployment has
 * explicitly activated `memberships.read`.
 *
 * Cross-domain reads keep their own permissions:
 *  - the optional `memberId` filter resolves a Member row to prove the filter
 *    is in scope, so it needs the `members.read` grant. Without it the read
 *    would answer NOT_FOUND for a member the caller may not read, which is a
 *    misleading denial rather than a truthful one;
 *  - `include=relations` projects optional Member and Plan summaries. Those
 *    are nullable by contract, so an unavailable relation is reported as a null
 *    summary instead of a denial, and no permission is implied by them.
 */
@Injectable()
export class MembershipsReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: MembershipQuery },
  ): Promise<Page<MembershipListRead>> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const evaluatedAt = new Date();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, {
          resource: 'memberships',
          permission: 'memberships.read',
          ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
        }, false, this.rbacRollout);
        if (query.memberId !== undefined) {
          // The filter names a Member, so the caller must be allowed to read
          // Members: without the grant the scoped lookup below would answer
          // NOT_FOUND for a member that exists.
          assertCustomerCoGrant(
            scope,
            { resource: 'members', permission: 'members.read' },
            this.rbacRollout,
          );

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
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  private async listWithRelations(
    tx: DatabaseTransaction,
    scope: Parameters<typeof customerPredicate>[0],
    predicates: SQL[],
    query: MembershipQuery,
    evaluatedAt: Date,
  ): Promise<Page<MembershipRead & MembershipWithRelations>> {
    // The Member and Plan projections are OPTIONAL: a role that may not read
    // one of them still receives the Membership, with that relation nulled.
    // Each relation is gated on its OWN action being effective right now -
    // granted on the role AND activated in this deployment - because the
    // underlying RLS only knows the stored grant. A stored grant the rollout
    // has not activated must not leak a name through the projection, and the
    // two relations are gated independently: one unavailable relation does not
    // withhold the other.
    const memberEffective = isCustomerPermissionEffective(
      scope,
      { resource: 'members', permission: 'members.read' },
      this.rbacRollout,
    );
    const planEffective = isCustomerPermissionEffective(
      scope,
      { resource: 'membership-plans', permission: 'plans.read' },
      this.rbacRollout,
    );
    const rows = await tx.select({
      membership: memberships,
      validity: membershipValiditySelection(evaluatedAt),
      member: { id: customers.id, firstName: customers.firstName, lastName: customers.lastName },
      plan: { id: membershipPlans.id, name: membershipPlans.name },
    })
      .from(memberships)
      .innerJoin(sites, and(eq(sites.id, memberships.siteId), eq(sites.organizationId, memberships.organizationId)))
      .leftJoin(customers, memberEffective
        ? and(
          eq(customers.id, memberships.customerId),
          eq(customers.organizationId, memberships.organizationId),
          eq(customers.siteId, memberships.siteId),
          customerPredicate(scope, customers),
        )
        : sql`false`)
      .leftJoin(membershipPlans, planEffective
        ? and(
          eq(membershipPlans.id, memberships.membershipPlanId),
          eq(membershipPlans.organizationId, memberships.organizationId),
          customerPredicate(scope, membershipPlans),
        )
        : sql`false`)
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
    query: MembershipDetailQuery = {},
  ): Promise<MembershipRead | MembershipDetailRead> {
    const evaluatedAt = new Date();
    return withCustomerRead(
      this.database,
      user,
      {
        organizationHeader: organizationId,
        resource: 'memberships',
        permission: 'memberships.read',
        rbacRollout: this.rbacRollout,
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

        const membership = toMembershipRead(row.membership, row.validity, evaluatedAt);
        if (query.include !== 'relations') return membership;

        const relations = await this.loadRelations(tx, scope, row.membership);
        return { ...membership, relations };
      },
    );
  }

  private async loadRelations(
    tx: DatabaseTransaction,
    scope: Parameters<typeof customerPredicate>[0],
    membership: typeof memberships.$inferSelect,
  ): Promise<MembershipRelationsRead> {
    const memberEffective = isCustomerPermissionEffective(
      scope,
      { resource: 'members', permission: 'members.read' },
      this.rbacRollout,
    );
    const planEffective = isCustomerPermissionEffective(
      scope,
      { resource: 'membership-plans', permission: 'plans.read' },
      this.rbacRollout,
    );

    let member: MembershipRelationsRead['member'] = { access: 'denied' };
    if (memberEffective) {
      const [row] = await tx
        .select({
          id: customers.id,
          organizationId: customers.organizationId,
          siteId: customers.siteId,
          firstName: customers.firstName,
          lastName: customers.lastName,
        })
        .from(customers)
        .where(
          and(
            customerPredicate(scope, customers),
            eq(customers.id, membership.customerId),
            eq(customers.organizationId, membership.organizationId),
            eq(customers.siteId, membership.siteId),
          ),
        );
      member = row ? { access: 'granted', ...row } : { access: 'missing' };
    }

    let plan: MembershipRelationsRead['plan'] = { access: 'denied' };
    if (planEffective) {
      const [row] = await tx
        .select({
          id: membershipPlans.id,
          organizationId: membershipPlans.organizationId,
          name: membershipPlans.name,
          price: membershipPlans.price,
          currency: membershipPlans.currency,
          durationMonths: membershipPlans.durationMonths,
        })
        .from(membershipPlans)
        .where(
          and(
            customerPredicate(scope, membershipPlans),
            eq(membershipPlans.id, membership.membershipPlanId),
            eq(membershipPlans.organizationId, membership.organizationId),
          ),
        );
      plan = row ? { access: 'granted', ...row } : { access: 'missing' };
    }

    return { member, plan };
  }
}
