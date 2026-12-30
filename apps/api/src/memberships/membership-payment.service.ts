import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { historyChanges } from '../admin-provisioning/history-changes.js';
import { CustomerDomainError, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import {
  customerPredicate,
  deferredInput,
  withCustomerWrite,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { date, trimmedText, uuid } from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { customers, membershipPlans, memberships } from '../database/schema/index.js';
import { conflict } from '../payments/calendar.js';
import { cashGatePlan, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { recordCommands, replay } from '../payments/idempotency.js';
import { createInitialPeriod } from '../payments/period-command.js';
import { agreementQuote, minorUnits, quoteDiffers, type QuoteChanged } from '../payments/quote.js';
import { buildImmediateCashReceipt } from '../payments/receipt.js';
import { hasSelectedFees } from '../fees/fee-collection.js';
import { decideInsuranceCollection, recordCollectedInsurance, requireInsuranceCollector } from '../insurance/insurance-payment.js';
import { idempotencyKey } from '../payments/validation.js';
import {
  confirmTerms,
  cashCoGrants,
  FREE_PLAN_REASON,
  FREE_PRICE,
  membershipCreationOperation,
  membershipEndDate,
  membershipTerms,
  paymentChoice,
  readPlan,
  recordedMembership,
  recordUnpaidMembership,
  refuseOverlap,
  type MembershipChanged,
  type RecordedMembership,
} from './membership-creation.js';
import { requeueMembersForAutoArchive } from '../member-auto-archive/requeue.js';
import { insertScopedMembership, membershipMember, requireActiveMember } from './memberships-write.service.js';

const settlementCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'members', permission: 'members.read' },
  { resource: 'membership-plans', permission: 'plans.read' },
];

const cancellationErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_found: 'NOT_FOUND',
  conflict: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

type CancellationResult = { state: 'cancelled' } | { state: keyof typeof cancellationErrors };

const importCorrectionErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_found: 'NOT_FOUND',
  archived: 'MEMBER_ARCHIVED',
  conflict: 'BUSINESS_CONFLICT',
  overlap: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

type ImportCorrectionResult =
  | { state: 'corrected'; previousEndDate: string; endDate: string }
  | { state: keyof typeof importCorrectionErrors };

type MembershipRequest = { organizationHeader: unknown; membershipId: unknown; key: unknown; body: unknown };

function recordInput(value: unknown) {
  const body = bodyRecord(value, [
    'memberId', 'siteId', 'planId', 'startDate', 'endDate', 'price', 'payment', 'pin', 'quoteVersion', 'priceChange', 'offerId', 'includeInsurance', 'insuranceVersion', 'feeSelections', 'feeVersion', 'feeAmountMinor',
  ]);
  required(body, ['memberId', 'siteId', 'planId', 'startDate', 'endDate', 'price', 'payment']);
  const { pin, confirmedVersion, ...paid } = paymentChoice(body);
  const payload = {
    memberId: uuid(body.memberId),
    siteId: uuid(body.siteId),
    planId: uuid(body.planId),
    startDate: date(body.startDate),
    endDate: date(body.endDate),
    ...paid,
  };
  return { payload, pin, confirmedVersion };
}

function settlementInput(value: unknown) {
  const body = bodyRecord(value, ['price', 'payment', 'pin', 'quoteVersion', 'priceChange']);
  required(body, ['price', 'payment']);
  return paymentChoice(body);
}

async function agreement(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string) {
  const [row] = await tx.select({
    membership: memberships,
    memberStatus: customers.status,
    archivedAt: customers.archivedAt,
    planName: membershipPlans.name,
    owedMinor: sql<string | null>`(
      SELECT period.price_minor::text FROM app.membership_periods AS period
      WHERE period.organization_id = ${memberships.organizationId}
        AND period.membership_id = ${memberships.id}
        AND period.status <> 'cancelled'
      ORDER BY period.starts_on, period.id LIMIT 1
    )`,
  }).from(memberships)
    .innerJoin(customers, and(
      eq(customers.organizationId, memberships.organizationId), eq(customers.id, memberships.customerId),
    ))
    .innerJoin(membershipPlans, and(
      eq(membershipPlans.organizationId, memberships.organizationId), eq(membershipPlans.id, memberships.membershipPlanId),
    ))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return row;
}

@Injectable()
export class MembershipPaymentService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    @Optional() private readonly config?: ConfigService,
  ) {}

  async record(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown):
    Promise<RecordedMembership | MembershipChanged> {
    const deferred = deferredInput(() => ({ key: idempotencyKey(rawKey), ...recordInput(input) }));
    const operation: CustomerOperation = {
      ...membershipCreationOperation(organizationHeader, () => {
        const { payment, priceChange, includeInsurance } = deferred.value().payload;
        return { cash: payment === 'cash' || includeInsurance === true || hasSelectedFees(deferred.value().payload), priceChanged: priceChange !== undefined };
      }, this.rbacRollout),
      resolveSiteId: () => deferred.value().payload.siteId,
    };
    try {
      return await withCashGate(this.database, user, operation, () => deferred.value().pin,
        async (tx) => {
          const gate = await cashGatePlan(tx, uuid(organizationHeader), deferred.value().payload.planId);
          return { ...gate, applies: gate.applies || (gate.value?.isActive === true && (deferred.value().payload.includeInsurance === true || hasSelectedFees(deferred.value().payload))) };
        },
        async (tx, scope, gatePlan) => {
          const { key, payload, confirmedVersion } = deferred.value();
          const { memberId, siteId, planId, startDate, endDate, payment, priceChange } = payload;
          const command = {
            organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'membership.record', key,
          };
          const { resourceId, hash } = await replay(tx, command, payload);
          if (resourceId !== undefined) return recordedMembership(tx, scope, resourceId, payment, payload.includeInsurance === true || hasSelectedFees(payload));

          const asked = { memberId, siteId, planId, startDate, endDate, status: 'active' } as const;
          const member = await membershipMember(tx, scope, memberId, startDate);
          const moved = confirmedVersion !== undefined && member.siteId !== siteId;
          requireActiveMember(member, moved ? member.siteId : siteId);
          const plan = gatePlan ?? await readPlan(tx, scope, planId);
          if (!plan) throw new CustomerDomainError('NOT_FOUND');
          const insuranceDecision = decideInsuranceCollection(member.insuranceDecision, {
            membershipStartsOn: startDate, selected: payload.includeInsurance === true });
          const { changed, offer, insurance, fees = [] } = await confirmTerms(tx, plan, payload, { memberId, siteId: member.siteId, moved, confirmedVersion, insurance: insuranceDecision, feeDecision: member.feeDecision });
          if (changed) return changed;
          const collectInsurance = insurance?.status === 'due' && insurance.selected ? insurance : null;
          if (collectInsurance || fees.length) requireInsuranceCollector(scope, member.siteId, this.rbacRollout);
          await refuseOverlap(tx, scope, payload);

          const membership = await insertScopedMembership(tx, scope, asked);
          const free = plan.price === FREE_PRICE;
          const period = await createInitialPeriod(tx, scope, command, membership, member.status,
            free ? FREE_PLAN_REASON : null,
            [{ command, hash, resourceType: 'membership', resourceId: membership.id }], offer);
          if (payment === 'later') {
            if (!free) await recordUnpaidMembership(tx, user.id, plan.name, membership, period.priceMinor);
            if (!collectInsurance && !fees.length) return { id: membership.id, periodId: period.id, receipt: null };
          }
          const paid = collectInsurance || fees.length ? await recordCollectedInsurance(tx, scope, {
            memberId, siteId, periodId: period.id, membershipId: membership.id,
            membershipMinor: period.priceMinor, payMembership: payment === 'cash' && !free,
            insurance: collectInsurance, fees, actorId: user.id, priceChange,
          }) : free ? null : await recordCashPayment(
            tx, scope.organizationId, period.id, period.priceMinor, user.id, siteId, {
              recordedAt: period.createdAt,
              priceChange: priceChange && { ...priceChange, memberId, membershipId: membership.id },
            },
          );
          const receipt = buildImmediateCashReceipt({
            member, site: { id: siteId, name: member.siteName }, plan, membership, period, payment: paid,
          });
          return { id: membership.id, periodId: period.id, receipt };
        }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async settle(user: AuthenticatedUser, request: MembershipRequest): Promise<RecordedMembership | QuoteChanged> {
    const deferred = deferredInput(() => ({
      membershipId: uuid(request.membershipId),
      key: idempotencyKey(request.key),
      ...settlementInput(request.body),
    }));
    const operation: CustomerOperation = {
      organizationHeader: request.organizationHeader,
      resource: 'memberships',
      permission: 'periods.generate',
      alsoRequire: 'periods.read',
      alsoRequireAcross: () => {
        const { payment, priceChange } = deferred.value();
        return [...settlementCoGrants, ...cashCoGrants({ cash: payment === 'cash', priceChanged: priceChange !== undefined })];
      },
      rbacRollout: this.rbacRollout,
    };
    try {
      return await withCashGate(this.database, user, operation, () => deferred.value().pin,
        async () => ({ applies: deferred.value().price !== FREE_PRICE }),
        async (tx, scope) => {
          const { membershipId, key, price, payment, priceChange, confirmedVersion } = deferred.value();
          const command = {
            organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'membership.settle', key,
          };
          const { resourceId, hash } = await replay(tx, command, {
            membershipId, price, payment, ...(priceChange ? { priceChange } : {}),
          });
          if (resourceId !== undefined) return recordedMembership(tx, scope, resourceId, payment);

          const { membership, memberStatus, archivedAt, planName, owedMinor } = await agreement(tx, scope, membershipId);
          if (archivedAt) throw new CustomerDomainError('MEMBER_ARCHIVED');
          if (owedMinor !== null ||
            membership.endDate !== membershipEndDate(membership.startDate, membership.intervalMonths)) conflict();
          const quote = agreementQuote(membership, planName);
          if (quoteDiffers(quote, confirmedVersion)) {
            const { siteId, startDate, endDate } = membership;
            return { quoteChanged: { siteId, startDate, endDate, quote } };
          }
          if (membership.priceMinor !== minorUnits(price)) conflict();
          const free = membership.priceMinor === 0n;
          const period = await createInitialPeriod(tx, scope, command, membership, memberStatus,
            free ? FREE_PLAN_REASON : null,
            [{ command, hash, resourceType: 'membership', resourceId: membership.id }]);
          if (payment === 'later') {
            if (!free) await recordUnpaidMembership(tx, user.id, planName, membership, period.priceMinor);
          } else if (!free) {
            await recordCashPayment(
              tx, scope.organizationId, period.id, period.priceMinor, user.id, membership.siteId, {
                recordedAt: period.createdAt,
                priceChange: priceChange && { ...priceChange, memberId: membership.customerId, membershipId: membership.id },
              },
            );
          }
          return recordedMembership(tx, scope, membership.id, payment);
        }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async cancelUnpaid(user: AuthenticatedUser, request: MembershipRequest): Promise<{ id: string; status: 'cancelled' }> {
    const deferred = deferredInput(() => {
      const body = bodyRecord(request.body, ['reason']);
      required(body, ['reason']);
      return {
        key: idempotencyKey(request.key),
        payload: { membershipId: uuid(request.membershipId), reason: trimmedText(body.reason, 500) },
      };
    });
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: request.organizationHeader, resource: 'membership-deadlines',
      }, async (tx, scope) => {
        const { key, payload } = deferred.value();
        const { membershipId, reason } = payload;
        const command = {
          organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'membership.unpaid_cancelled', key,
        };
        const { resourceId, hash } = await replay(tx, command, payload);
        if (resourceId === undefined) {
          const { membership, planName, owedMinor } = await agreement(tx, scope, membershipId);
          const [row] = await tx.execute<{ result: CancellationResult }>(sql`
            SELECT private.cancel_unpaid_membership(
              ${scope.organizationId}::uuid, ${membershipId}::uuid, ${reason}::text
            ) AS result
          `);
          if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
          if (row.result.state !== 'cancelled') throw new CustomerDomainError(cancellationErrors[row.result.state]);
          await recordCommands(tx, [{
            command, hash, resourceType: 'membership', resourceId: membershipId,
            metadata: membershipTerms(planName, membership, owedMinor ?? undefined),
            history: {
              category: 'membership', siteId: membership.siteId, memberId: membership.customerId, personal: { reason },
            },
          }]);
          await requeueMembersForAutoArchive(tx, this.config, scope.organizationId, [membership.customerId]);
        }
        return { id: membershipId, status: 'cancelled' as const };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async correctImport(user: AuthenticatedUser, request: MembershipRequest): Promise<{ id: string; endDate: string }> {
    const deferred = deferredInput(() => {
      const body = bodyRecord(request.body, ['expectedEndDate', 'endDate', 'reason']);
      required(body, ['expectedEndDate', 'endDate', 'reason']);
      return {
        key: idempotencyKey(request.key),
        payload: {
          membershipId: uuid(request.membershipId),
          expectedEndDate: date(body.expectedEndDate),
          endDate: date(body.endDate),
          reason: trimmedText(body.reason, 500),
        },
      };
    });
    try {
      return await withCustomerWrite(this.database, user, {
        organizationHeader: request.organizationHeader, resource: 'membership-deadlines',
      }, async (tx, scope) => {
        const { key, payload } = deferred.value();
        const { membershipId, expectedEndDate, endDate, reason } = payload;
        const command = {
          organizationId: scope.organizationId, actorAuthUserId: user.id, operation: 'membership.import_corrected', key,
        };
        const { resourceId, hash } = await replay(tx, command, payload);
        if (resourceId === undefined) {
          const { membership } = await agreement(tx, scope, membershipId);
          const [row] = await tx.execute<{ result: ImportCorrectionResult }>(sql`
            SELECT private.correct_imported_coverage(
              ${scope.organizationId}::uuid, ${membershipId}::uuid,
              ${expectedEndDate}::date, ${endDate}::date
            ) AS result
          `);
          if (!row?.result) throw new CustomerDomainError('INTERNAL_ERROR');
          if (row.result.state !== 'corrected') {
            throw new CustomerDomainError(importCorrectionErrors[row.result.state]);
          }
          await recordCommands(tx, [{
            command, hash, resourceType: 'membership', resourceId: membershipId,
            metadata: {
              membershipId,
              changes: historyChanges(
                { endDate: row.result.previousEndDate },
                { endDate: row.result.endDate },
              ),
            },
            history: {
              category: 'membership', siteId: membership.siteId, memberId: membership.customerId, personal: { reason },
            },
          }]);
          await requeueMembersForAutoArchive(tx, this.config, scope.organizationId, [membership.customerId]);
        }
        return { id: membershipId, endDate };
      }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
