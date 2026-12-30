import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { deferredInput, readCustomerScope } from '../customer-domain/scope/customer-scope.js';
import { Injectable } from '@nestjs/common';
import { and, asc, eq } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  customerPredicate,
  CustomerDomainError,
  uuid,
  type CustomerScope,
} from '../customer-domain/index.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import * as scalar from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { membershipPlans, memberships, sites } from '../database/schema/index.js';
import {
  confirmTerms,
  firstPeriodId,
  FREE_PLAN_REASON,
  FREE_PRICE,
  membershipCreationOperation,
  paymentChoice,
  readPlan,
  recordedMembership,
  recordUnpaidMembership,
  refuseOverlap,
} from '../memberships/membership-creation.js';
import { activeMembershipMember, insertScopedMembership } from '../memberships/memberships-write.service.js';
import { planOffersColumn, quotedOffers } from '../offers/plan-offers.js';
import { cashGatePlan, cashPin, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { addCalendarDays, conflict, siteDate } from '../payments/calendar.js';
import { recordCommands, replay, type CommandRecord } from '../payments/idempotency.js';
import { createInitialPeriod } from '../payments/period-command.js';
import { planQuote } from '../payments/quote.js';
import { buildImmediateCashReceipt } from '../payments/receipt.js';
import { feeDecisionColumn, hasSelectedFees } from '../fees/fee-collection.js';
import { decideInsuranceCollection, insuranceDecisionColumn, recordCollectedInsurance, requireInsuranceCollector } from '../insurance/insurance-payment.js';
import { idempotencyKey } from '../payments/validation.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';

async function original(tx: DatabaseTransaction, scope: CustomerScope, id: string, startDate: string) {
  const [row] = await tx.select({
    id: memberships.id,
    organizationId: memberships.organizationId,
    siteId: memberships.siteId,
    customerId: memberships.customerId,
    membershipPlanId: memberships.membershipPlanId,
    startDate: memberships.startDate,
    endDate: memberships.endDate,
    status: memberships.status,
    siteName: sites.name,
    feeDecision: feeDecisionColumn(scope.organizationId, memberships.siteId, memberships.customerId),
    insuranceDecision: insuranceDecisionColumn(scope.organizationId, { memberId: memberships.customerId, siteId: memberships.siteId, membershipStartsOn: startDate }),
  }).from(memberships).innerJoin(sites, and(
    eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId),
  )).where(and(
    customerPredicate(scope, memberships), eq(memberships.id, id),
  ));
  return requireRenewable(row);
}

function requireRenewable<T extends { status: string }>(row: T | undefined): T {
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  if (row.status === 'cancelled' || row.status === 'suspended') conflict();
  return row;
}

function renewalInput(value: unknown, rawKey: unknown) {
  const body = bodyRecord(value, [
    'planId', 'startDate', 'endDate', 'price', 'collectCash', 'payment', 'pin', 'quoteVersion', 'priceChange', 'offerId', 'includeInsurance', 'insuranceVersion', 'feeSelections', 'feeVersion', 'feeAmountMinor',
  ]);
  const terms = { planId: uuid(body.planId), startDate: scalar.date(body.startDate), endDate: scalar.date(body.endDate) };
  if (Object.hasOwn(body, 'payment')) {
    if (Object.hasOwn(body, 'collectCash')) throw new CustomerDomainError('VALIDATION_ERROR');
    const { pin, price, payment, confirmedVersion, priceChange, offerId, includeInsurance, insuranceVersion, feeSelections, feeVersion, feeAmountMinor } = paymentChoice(body);
    return {
      ...terms, pin, confirmedVersion, choice: payment, collectCash: payment === 'cash', key: idempotencyKey(rawKey),
      priceChange, includeInsurance, payload: { ...terms, price, payment, ...(priceChange ? { priceChange } : {}), ...(offerId ? { offerId } : {}),
        ...(includeInsurance === undefined ? {} : { includeInsurance }), ...(insuranceVersion === undefined ? {} : { insuranceVersion }), ...(feeSelections === undefined ? {} : { feeSelections }), ...(feeVersion === undefined ? {} : { feeVersion, feeAmountMinor }) },
    };
  }
  if (['quoteVersion', 'priceChange', 'offerId', 'includeInsurance', 'insuranceVersion', 'feeSelections', 'feeVersion', 'feeAmountMinor'].some((key) => Object.hasOwn(body, key))) throw new CustomerDomainError('VALIDATION_ERROR');
  if (typeof body.price !== 'string' || !/^\d{1,10}\.\d{2}$/.test(body.price)) throw new CustomerDomainError('VALIDATION_ERROR');
  const collectCash = body.collectCash === undefined ? false : scalar.boolean(body.collectCash);
  const givenPin = collectCash && body.pin !== undefined ? cashPin(body.pin) : null;
  return {
    ...terms, confirmedVersion: undefined, choice: undefined, priceChange: undefined, includeInsurance: undefined, collectCash, pin: collectCash ? givenPin : undefined,
    key: collectCash ? idempotencyKey(rawKey) : '',
    payload: { ...terms, price: body.price, ...(collectCash ? { collectCash: true } : {}) },
  };
}

@Injectable()
export class RenewalService {
  constructor(
    private readonly db: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(db),
  ) {}

  async optionsForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string },
    budget?: IdentityReadBudget,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId: org, id } = input();
        return readCustomerScope(tx, user, {
          organizationHeader: org,
          resource: 'memberships',
          permission: 'memberships.create',
          alsoRequireAcross: [
            { resource: 'memberships', permission: 'periods.generate' },
            { resource: 'memberships', permission: 'memberships.read' },
            { resource: 'membership-plans', permission: 'plans.read' },
          ],
          rbacRollout: this.rbacRollout,
        }, async (tx, scope) => {
          const [agreement] = await tx.select({
            status: memberships.status, endDate: memberships.endDate,
            membershipPlanId: memberships.membershipPlanId, timezone: sites.timezone,
            memberId: memberships.customerId, siteId: memberships.siteId,
          }).from(memberships).innerJoin(sites, and(
            eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId),
          )).where(and(customerPredicate(scope, memberships), eq(memberships.id, id)));
          const row = requireRenewable(agreement);
          if (!row.timezone) throw new CustomerDomainError('NOT_FOUND');
          const plans = await tx.select({ id: membershipPlans.id, name: membershipPlans.name, price: membershipPlans.price,
            months: membershipPlans.durationMonths,
            offers: planOffersColumn({ organizationId: org, siteId: row.siteId, memberId: row.memberId }, membershipPlans.id) }).from(membershipPlans)
            .where(and(eq(membershipPlans.organizationId, org), eq(membershipPlans.isActive, true))).orderBy(asc(membershipPlans.name), asc(membershipPlans.id));
          const todayStart = siteDate(new Date(), row.timezone);
          const contiguousStart = addCalendarDays(row.endDate, 1);
          const isLate = row.endDate < todayStart;
          const defaultStart = isLate ? todayStart : contiguousStart;
          return {
            start: defaultStart,
            isLate,
            expiredOn: isLate ? row.endDate : null,
            defaultStart,
            contiguousStart,
            todayStart,
            planId: row.membershipPlanId,
            plans: plans.map(({ offers, ...plan }) => {
              const terms = { ...plan, durationMonths: plan.months };
              const holder = { memberId: row.memberId, siteId: row.siteId };
              return { ...plan, quote: planQuote(terms, holder), offers: quotedOffers(terms, holder, offers) };
            }),
          };
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async renew(user: AuthenticatedUser, organizationHeader: unknown, rawId: unknown, body: unknown, rawKey: unknown) {
    const deferred = deferredInput(() => ({
      org: scalar.uuid(organizationHeader), id: uuid(rawId), ...renewalInput(body, rawKey),
    }));
    try {
      return await withCashGate(this.db, user,
        membershipCreationOperation(organizationHeader, () => {
          const { collectCash, priceChange, includeInsurance } = deferred.value();
          return { cash: collectCash || includeInsurance === true || hasSelectedFees(deferred.value().payload), priceChanged: priceChange !== undefined };
        }, this.rbacRollout),
        () => deferred.value().pin, async (tx) => {
          const gate = await cashGatePlan(tx, deferred.value().org, deferred.value().planId);
          return { ...gate, applies: gate.applies || (gate.value?.isActive === true && (deferred.value().includeInsurance === true || hasSelectedFees(deferred.value().payload))) };
        }, async (tx, scope, gatePlan) => {
          const { id, key, payload, choice, collectCash, planId, startDate, endDate, confirmedVersion, priceChange, includeInsurance } = deferred.value();
          const identity = { organizationId: scope.organizationId, actorAuthUserId: user.id };
          const membershipCommand = { ...identity, key: id, operation: 'membership.renew' };
          const answer = async (membershipId: string) => choice !== undefined || collectCash
            ? recordedMembership(tx, scope, membershipId, choice ?? 'cash', includeInsurance === true || hasSelectedFees(payload))
            : { id: membershipId, periodId: await firstPeriodId(tx, scope, membershipId) };
          const saved: Omit<CommandRecord, 'resourceId'>[] = [];
          if (choice !== undefined || collectCash) {
            const command = { ...identity, key, operation: 'membership-renew.request' };
            const { resourceId, hash } = await replay(tx, command, { membershipId: id, ...payload });
            if (resourceId) return answer(resourceId);
            saved.push({ command, hash, resourceType: 'membership' });
          }
          if (choice === undefined) {
            const { resourceId, hash } = await replay(tx, membershipCommand, payload);
            if (resourceId) {
              if (saved.length > 0) await recordCommands(tx, saved.map((command) => ({ ...command, resourceId })));
              return answer(resourceId);
            }
            saved.unshift({ command: membershipCommand, hash, resourceType: 'membership' });
          }
          const old = await original(tx, scope, id, startDate);
          const plan = gatePlan === undefined ? await readPlan(tx, scope, planId) : gatePlan;
          if (!plan) conflict();
          const insuranceDecision = decideInsuranceCollection(old.insuranceDecision, {
            membershipStartsOn: startDate, selected: includeInsurance === true });
          const { changed, offer, insurance, fees = [] } = await confirmTerms(tx, plan, payload, {
            memberId: old.customerId, siteId: old.siteId, renewedMemberId: old.customerId, confirmedVersion, insurance: insuranceDecision, feeDecision: old.feeDecision,
          });
          if (changed) {
            if (choice === undefined) conflict();
            return changed;
          }
          const collectInsurance = insurance?.status === 'due' && insurance.selected ? insurance : null;
          if (collectInsurance || fees.length) requireInsuranceCollector(scope, old.siteId, this.rbacRollout);
          if (startDate <= old.endDate) conflict();
          await refuseOverlap(tx, scope, { memberId: old.customerId, planId, startDate, endDate });
          const renewal = { memberId: old.customerId, siteId: old.siteId, planId, startDate, endDate, status: 'active' } as const;
          const member = await activeMembershipMember(tx, scope, renewal);
          const next = await insertScopedMembership(tx, scope, renewal);
          const free = plan.price === FREE_PRICE;
          const exemptReason = choice === undefined && !collectCash ? 'Formule gratuite' : FREE_PLAN_REASON;
          const period = await createInitialPeriod(tx, scope, membershipCommand, next, member.status, free ? exemptReason : null,
            saved.map((command) => ({ ...command, resourceId: next.id })), offer);
          if (choice === 'later') {
            if (!free) await recordUnpaidMembership(tx, user.id, plan.name, next, period.priceMinor);
            if (!collectInsurance && !fees.length) return { id: next.id, periodId: period.id, receipt: null };
          }
          if (!collectCash && !collectInsurance && !fees.length) return { id: next.id, periodId: period.id };
          const payment = collectInsurance || fees.length ? await recordCollectedInsurance(tx, scope, {
            memberId: old.customerId, siteId: next.siteId, periodId: period.id, membershipId: next.id,
            membershipMinor: period.priceMinor, payMembership: collectCash && !free,
            insurance: collectInsurance, fees, actorId: user.id, priceChange,
          }) : free
            ? null
            : await recordCashPayment(tx, scope.organizationId, period.id, period.priceMinor, user.id, next.siteId, {
              recordedAt: period.createdAt,
              priceChange: priceChange && { ...priceChange, memberId: old.customerId, membershipId: next.id },
            });
          return {
            id: next.id,
            periodId: period.id,
            receipt: buildImmediateCashReceipt({
              member,
              site: { id: next.siteId, name: old.siteName },
              plan,
              membership: next,
              period,
              payment,
            }),
          };
        }, deferred.validate);
    } catch (error) { throw translateCustomerDatabaseError(error); }
  }
}
