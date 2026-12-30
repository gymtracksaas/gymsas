import { feeChoices, feeDecisionColumn } from '../fees/fee-collection.js';
import { decideInsuranceCollection, insuranceDecisionColumn } from '../insurance/insurance-payment.js';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, sql } from 'drizzle-orm';

import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import type {
  CreateMembership,
  PatchMembership,
} from '../customer-domain/contracts/requests.js';
import {
  type Membership,
  toMembership,
} from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  membershipInsert,
  membershipUpdate,
} from '../customer-domain/persistence/customer-write.js';
import {
  assertCustomerCoGrant,
  customerPredicate,
  deferredInput,
  withCustomerWrite,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { createMembership, mergedMembershipDates, patchMembership } from '../customer-domain/validation/resources.js';
import { uuid } from '../customer-domain/validation/scalars.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import {
  customers,
  membershipPlans,
  membershipPeriods,
  memberships,
} from '../database/schema/index.js';

/**
 * Whether the caller can observe a membership's billing coverage.
 *
 * `app.membership_periods` is readable today only by legacy Owner and Manager
 * staff: its SELECT policy has no custom-role branch, because financial
 * authorization belongs to GYM-93. A custom role therefore reads zero period
 * rows whatever it is granted, so an empty period read is NOT evidence that no
 * coverage exists.
 *
 * Until the database exposes coverage to a custom principal, an agreement
 * correction by a custom role is refused instead of being resolved from an
 * RLS-filtered empty result. The database trigger
 * (`private.sync_membership_payment_snapshot`) remains the last line of defence
 * and is untouched; this rule removes the API's dependence on that trigger's
 * owner privileges for the caller it protects.
 */
function canObserveMembershipCoverage(scope: CustomerScope): boolean {
  return scope.role !== 'custom';
}

export async function membershipMember(tx: DatabaseTransaction, scope: CustomerScope, memberId: string, membershipStartsOn?: string | null) {
  const [member] = await tx
    .select({
      id: customers.id,
      siteId: customers.siteId,
      status: customers.status,
      archivedAt: customers.archivedAt,
      fullName: customers.fullName,
      firstName: customers.firstName,
      lastName: customers.lastName,
      phone: customers.phone,
      memberNumber: customers.memberNumber,
      memberCode: customers.memberCode,
      feeDecision: membershipStartsOn === undefined ? sql<null>`NULL::jsonb` : feeDecisionColumn(scope.organizationId, customers.siteId, memberId),
      insuranceDecision: membershipStartsOn === undefined ? sql<null>`NULL::jsonb` : insuranceDecisionColumn(scope.organizationId, { memberId, siteId: customers.siteId, membershipStartsOn }),
      siteName: sql<string>`(SELECT s.name FROM app.sites s
        WHERE s.organization_id = customers.organization_id AND s.id = customers.site_id)`,
    })
    .from(customers)
    .where(
      and(
        customerPredicate(scope, customers),
        eq(customers.id, memberId),
      ),
    );

  if (!member) {
    throw new CustomerDomainError('NOT_FOUND');
  }

  return member;
}

export async function activeMembershipMember(tx: DatabaseTransaction, scope: CustomerScope, input: CreateMembership) {
  const member = await membershipMember(tx, scope, input.memberId);
  requireActiveMember(member, input.siteId);
  return member;
}

export function requireActiveMember(
  member: { siteId: string; archivedAt: Date | null; status: string },
  siteId: string,
): void {
  if (member.siteId !== siteId) {
    throw new CustomerDomainError('BUSINESS_CONFLICT');
  }

  if (member.archivedAt) throw new CustomerDomainError('MEMBER_ARCHIVED');

  if (member.status !== 'active') {
    throw new CustomerDomainError('BUSINESS_CONFLICT');
  }
}

async function createScopedMembership(tx: DatabaseTransaction, scope: CustomerScope, input: CreateMembership) {
  const member = await membershipMember(tx, scope, input.memberId, input.startDate);
  requireActiveMember(member, input.siteId);
  if (feeChoices(member.feeDecision?.candidates ?? [], member.feeDecision?.first === true, 'membership').some(fee => fee.required)) throw new CustomerDomainError('BUSINESS_CONFLICT');
  const insurance = decideInsuranceCollection(member.insuranceDecision, { membershipStartsOn: input.startDate, selected: false });
  if (insurance.status === 'due' && insurance.required) throw new CustomerDomainError('BUSINESS_CONFLICT');
  const [plan] = await tx
    .select({
      id: membershipPlans.id,
      isActive: membershipPlans.isActive,
    })
    .from(membershipPlans)
    .where(
      and(
        customerPredicate(scope, membershipPlans),
        eq(membershipPlans.id, input.planId),
      ),
    );

  if (!plan) {
    throw new CustomerDomainError('NOT_FOUND');
  }

  if (!plan.isActive) {
    throw new CustomerDomainError('BUSINESS_CONFLICT');
  }

  return toMembership(await insertScopedMembership(tx, scope, input));
}

export async function insertScopedMembership(tx: DatabaseTransaction, scope: CustomerScope, input: CreateMembership) {
  const values = membershipInsert(scope.organizationId, input);

  const [inserted] = await tx.execute<typeof memberships.$inferSelect>(sql`
    INSERT INTO app.memberships (
      organization_id,
      site_id,
      customer_id,
      membership_plan_id,
      start_date,
      end_date,
      status
    )
    VALUES (
      ${values.organizationId},
      ${values.siteId},
      ${values.customerId},
      ${values.membershipPlanId},
      ${values.startDate},
      ${values.endDate},
      ${values.status}
    )
    RETURNING id, organization_id AS "organizationId", site_id AS "siteId",
      customer_id AS "customerId", membership_plan_id AS "membershipPlanId",
      start_date AS "startDate", end_date AS "endDate", price_minor AS "priceMinor",
      interval_months AS "intervalMonths", calendar_rule_id AS "calendarRuleId",
      currency, status, imported_from_file AS "importedFromFile",
      created_at AS "createdAt", updated_at AS "updatedAt"
  `);

  if (!inserted || inserted.organizationId !== scope.organizationId || inserted.siteId !== input.siteId) {
    throw new CustomerDomainError('INTERNAL_ERROR');
  }
  return {
    ...inserted,
    priceMinor: BigInt(inserted.priceMinor),
    createdAt: new Date(inserted.createdAt),
    updatedAt: new Date(inserted.updatedAt),
  };
}

async function assertAgreementCorrection(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  membershipId: string,
  current: { planId: string; startDate: string; endDate: string },
  patch: PatchMembership,
): Promise<void> {
  const changesAgreement =
    (patch.planId !== undefined && patch.planId !== current.planId) ||
    (patch.startDate !== undefined && patch.startDate !== current.startDate) ||
    (patch.endDate !== undefined && patch.endDate !== current.endDate);
  if (!changesAgreement) return;
  // A caller that cannot observe coverage cannot prove that the agreement is
  // unprotected, so the correction is denied before any write. Denying is
  // uniform: it never reveals whether the membership carries coverage.
  if (!canObserveMembershipCoverage(scope)) {
    throw new CustomerDomainError('FORBIDDEN');
  }
  const [period] = await tx
    .select({ id: membershipPeriods.id })
    .from(membershipPeriods)
    .where(
      and(
        eq(membershipPeriods.organizationId, scope.organizationId),
        eq(membershipPeriods.membershipId, membershipId),
      ),
    )
    .limit(1);
  if (period) throw new CustomerDomainError('BUSINESS_CONFLICT');
}

/**
 * Membership writes for legacy Owner/Manager staff and, since GYM-92, for
 * custom roles holding the exact action permission.
 *
 * `POST /memberships` declares `memberships.create` (site-scoped to the
 * requested site) and `PATCH /memberships/:membershipId` declares
 * `memberships.update`; a role holding only `memberships.read` can never
 * reach either route.
 *
 * Both routes additionally require `memberships.read` (`alsoRequire`): the
 * contracted POST/PATCH echo reads the affected row back through the SELECT
 * policy, which stays keyed on `memberships.read` only. A write grant never
 * implies general read, so a write-only role is denied fail-closed with
 * FORBIDDEN.
 *
 * The create route reads the referenced Member and Plan, so it also declares
 * the cross-resource co-grants `members.read` and `plans.read` (GYM-92): those
 * keys belong to their own resources and cannot be expressed as a same-resource
 * co-grant. The update route reads a Plan only when the request changes it, so
 * its `plans.read` co-grant is asserted at that point instead.
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated the membership actions.
 */
@Injectable()
export class MembershipsWriteService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    @Optional() private readonly config?: ConfigService,
  ) {}

  async create(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    body: unknown,
  ): Promise<Membership> {
    const deferred = deferredInput(() => createMembership(body));
    try {
      return await withCustomerWrite(
        this.database,
        user,
        {
          organizationHeader,
          resource: 'memberships',
          permission: 'memberships.create',
          alsoRequire: 'memberships.read',
          alsoRequireAcross: [
            { resource: 'members', permission: 'members.read' },
            { resource: 'membership-plans', permission: 'plans.read' },
          ],
          rbacRollout: this.rbacRollout,
          resolveSiteId: () => deferred.value().siteId,
        },
        (tx, scope) => createScopedMembership(tx, scope, deferred.value()),
        deferred.validate,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async patch(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawMembershipId: unknown,
    body: unknown,
  ): Promise<Membership> {
    const deferred = deferredInput(() => ({
      membershipId: uuid(rawMembershipId),
      patch: patchMembership(body),
    }));
    try {
      return await withCustomerWrite(
        this.database,
        user,
        {
          organizationHeader,
          resource: 'memberships',
          permission: 'memberships.update',
          alsoRequire: 'memberships.read',
          rbacRollout: this.rbacRollout,
        },
        async (tx, scope) => {
          const { membershipId, patch } = deferred.value();
          // The locked read carries the same site scope as the update itself:
          // an Owner reaches every site of the organization, every other role
          // only its assigned sites. A membership outside that scope is not
          // found, so no lock and no response can reveal it.
          const [locked] = await tx
            .select({
              id: memberships.id,
              siteId: memberships.siteId,
              customerId: memberships.customerId,
              membershipPlanId: memberships.membershipPlanId,
              startDate: memberships.startDate,
              endDate: memberships.endDate,
              status: memberships.status,
              importedFromFile: memberships.importedFromFile,
            })
            .from(memberships)
            .where(
              and(
                eq(memberships.id, membershipId),
                customerPredicate(scope, memberships),
              ),
            )
            .for('update');

          if (!locked) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          const startDate = locked.startDate;
          const endDate = locked.endDate;
          const planId = locked.membershipPlanId;

          if (
            typeof startDate !== 'string' ||
            typeof endDate !== 'string' ||
            typeof planId !== 'string'
          ) {
            throw new CustomerDomainError('INTERNAL_ERROR');
          }

          mergedMembershipDates(
            {
              startDate,
              endDate,
            },
            patch,
          );

          const changesDatesOrPlan =
            (patch.startDate !== undefined && patch.startDate !== startDate) ||
            (patch.endDate !== undefined && patch.endDate !== endDate) ||
            (patch.planId !== undefined && patch.planId !== planId);
          if (locked.importedFromFile && changesDatesOrPlan) {
            throw new CustomerDomainError('BUSINESS_CONFLICT');
          }

          let planNames: { from: string | null; to: string } | undefined;
          if (patch.planId !== undefined) {
            // The request names a Plan, so the caller must be allowed to read
            // Plans. Without the grant the scoped lookup below would answer
            // NOT_FOUND for a plan that exists.
            assertCustomerCoGrant(
              scope,
              { resource: 'membership-plans', permission: 'plans.read' },
              this.rbacRollout,
            );

            const plans = await tx
              .select({
                id: membershipPlans.id,
                name: membershipPlans.name,
                isActive: membershipPlans.isActive,
              })
              .from(membershipPlans)
              .where(
                and(
                  customerPredicate(scope, membershipPlans),
                  inArray(membershipPlans.id, [...new Set([planId, patch.planId])]),
                ),
              );
            const plan = plans.find((candidate) => candidate.id === patch.planId);

            if (!plan) {
              throw new CustomerDomainError('NOT_FOUND');
            }

            if (!plan.isActive) {
              throw new CustomerDomainError('BUSINESS_CONFLICT');
            }

            if (plan.id !== planId) {
              planNames = {
                from: plans.find((candidate) => candidate.id === planId)?.name ?? null,
                to: plan.name,
              };
            }
          }

          await assertAgreementCorrection(
            tx,
            scope,
            membershipId,
            { planId, startDate, endDate },
            patch,
          );

          const [updated] = await tx
            .update(memberships)
            .set(membershipUpdate(patch, new Date()))
            .where(
              and(
                customerPredicate(scope, memberships),
                eq(memberships.id, membershipId),
              ),
            )
            .returning();

          if (!updated) {
            throw new CustomerDomainError('NOT_FOUND');
          }

          const changes = {
            ...(planNames ? { planName: planNames } : {}),
            ...historyChanges(
              { startDate, endDate, status: locked.status },
              { startDate: updated.startDate, endDate: updated.endDate, status: updated.status },
            ),
          };
          if (Object.keys(changes).length > 0) {
            await recordAuditEvent(tx, {
              actorAuthUserId: user.id,
              eventType: 'membership.updated',
              organizationId: scope.organizationId,
              resourceType: 'membership',
              resourceId: updated.id,
              metadata: { membershipId: updated.id, changes },
              history: { category: 'membership', siteId: locked.siteId, memberId: locked.customerId },
            });
          }
          if (updated.endDate < locked.endDate || updated.status !== locked.status) {
            await requeueMembersForAutoArchive(tx, this.config, scope.organizationId, [locked.customerId]);
          }

          return toMembership(updated);
        },
        deferred.validate,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
