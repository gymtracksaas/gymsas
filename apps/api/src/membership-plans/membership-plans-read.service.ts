import { CredentialGateService } from '../auth/credential-gate.service.js';
import { organizationHeader } from '../customer-domain/validation/scalars.js';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, getTableColumns, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { DatabaseService, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { membershipPlans } from '../database/schema/membership-plans.schema.js';
import type { MembershipPlanQuery } from '../customer-domain/contracts/requests.js';
import { type MembershipPlan, type Page, toMembershipPlan } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, readCustomerScope, type CustomerPermissionCoGrant } from '../customer-domain/scope/customer-scope.js';
import { offerSite, planOffersColumn, quotedOffers, type PlanOffer, type QuotedOffer } from '../offers/plan-offers.js';
import { planQuote, type Quote } from '../payments/quote.js';
import { literalPrefixPattern } from '../customer-domain/validation/query.js';

type QuotedPlan = MembershipPlan & { quote: Quote; offers?: QuotedOffer[] };

const offerCoGrants: readonly CustomerPermissionCoGrant[] = [{ resource: 'memberships', permission: 'memberships.create' }];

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
    database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly gate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async list(user: AuthenticatedUser, header: unknown, parse: () => MembershipPlanQuery, budget?: IdentityReadBudget): Promise<Page<QuotedPlan>> {
    return this.gate.withAllowedIdentityRead(user, (tx) => {
      const organizationId = organizationHeader(header);
      const query = parse();
      const { offersFor } = query;
      return readCustomerScope(tx, user, {
        organizationHeader: organizationId, resource: 'membership-plans',
        permission: 'plans.read', rbacRollout: this.rbacRollout,
        alsoRequireAcross: offersFor ? offerCoGrants : [],
      }, async (tx, scope) => {
        if (offersFor?.siteId && scope.role !== 'owner' && !scope.siteIds.includes(offersFor.siteId)) {
          throw new CustomerDomainError('FORBIDDEN', 'site_denied');
        }
        await reserveReadStatement(tx, budget);
        const predicates: SQL[] = [customerPredicate(scope, membershipPlans)];
        if (query.isActive !== undefined) predicates.push(eq(membershipPlans.isActive, query.isActive));
        if (query.q !== undefined) {
          const pattern = literalPrefixPattern(query.q);
          predicates.push(sql`${membershipPlans.name} ILIKE ${pattern} ESCAPE '!'`);
        }
        const rows = await tx.select({
          ...getTableColumns(membershipPlans),
          offers: offersFor
            ? planOffersColumn({
              organizationId: scope.organizationId, memberId: offersFor.memberId,
              siteId: offersFor.siteId ?? offerSite(scope, offersFor.memberId),
            }, membershipPlans.id)
            : sql<PlanOffer[] | null>`NULL`,
        }).from(membershipPlans).where(and(...predicates))
          .orderBy(desc(membershipPlans.createdAt), desc(membershipPlans.id))
          .limit(query.limit + 1).offset(query.offset);
        return { items: rows.slice(0, query.limit).map((row) => ({
          ...toMembershipPlan(row), quote: planQuote(row),
          ...(offersFor ? { offers: quotedOffers(row, undefined, row.offers) } : {}),
        })), limit: query.limit,
          offset: query.offset, hasMore: rows.length > query.limit };
      });
    }, budget);
  }

  async get(user: AuthenticatedUser, header: unknown, parse: () => string, budget?: IdentityReadBudget): Promise<MembershipPlan> {
    return this.gate.withAllowedIdentityRead(user, (tx) => {
      const organizationId = organizationHeader(header);
      const planId = parse();
      return readCustomerScope(tx, user, {
        organizationHeader: organizationId, resource: 'membership-plans',
        permission: 'plans.read', rbacRollout: this.rbacRollout,
      }, async (tx, scope) => {
        await reserveReadStatement(tx, budget);
        const [row] = await tx.select().from(membershipPlans).where(and(
          customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId),
        ));
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return toMembershipPlan(row);
      });
    }, budget);
  }
}
