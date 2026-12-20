import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { deferredInput, readCustomerScope } from '../customer-domain/scope/customer-scope.js';
import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, eq, gte, lte, ne } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  customerPredicate,
  CustomerDomainError,
  uuid,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/index.js';
import { bodyRecord } from '../customer-domain/validation/body.js';
import * as scalar from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { membershipPeriods, membershipPlans, memberships, sites } from '../database/schema/index.js';
import { activeMembershipMember, insertScopedMembership } from '../memberships/memberships-write.service.js';
import { cashGatePlan, cashPin, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { addCalendarDays, calendarAnniversary, conflict, siteDate } from '../payments/calendar.js';
import { replay, recordCommand } from '../payments/idempotency.js';
import { createInitialPeriod } from '../payments/period-command.js';
import { buildImmediateCashReceipt, readCashResult } from '../payments/receipt.js';
import { idempotencyKey } from '../payments/validation.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';

async function original(tx: DatabaseTransaction, scope: CustomerScope, id: string) {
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

const renewCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'members', permission: 'members.read' },
  { resource: 'membership-plans', permission: 'plans.read' },
];

async function settled(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string,
  collectCash: boolean) {
  if (collectCash) {
    const { periodId, receipt } = await readCashResult(tx, scope, membershipId);
    return { id: membershipId, periodId, receipt };
  }
  const [period] = await tx.select({ id: membershipPeriods.id }).from(membershipPeriods)
    .where(and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.membershipId, membershipId)))
    .orderBy(asc(membershipPeriods.startsOn)).limit(1);
  if (!period) conflict();
  return { id: membershipId, periodId: period.id };
}

function renewOperation(org: unknown, collectCash: () => boolean, rbacRollout: RbacRolloutState): CustomerOperation {
  return {
    organizationHeader: org,
    resource: 'memberships',
    permission: 'memberships.create',
    alsoRequire: 'periods.generate',
    alsoRequireAcross: () => collectCash()
      ? [...renewCoGrants, { resource: 'memberships', permission: 'payments.collect' }]
      : [...renewCoGrants],
    rbacRollout,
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
          }).from(memberships).innerJoin(sites, and(
            eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId),
          )).where(and(customerPredicate(scope, memberships), eq(memberships.id, id)));
          const row = requireRenewable(agreement);
          if (!row.timezone) throw new CustomerDomainError('NOT_FOUND');
          const plans = await tx.select({ id: membershipPlans.id, name: membershipPlans.name, price: membershipPlans.price,
            months: membershipPlans.durationMonths }).from(membershipPlans)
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
            plans,
          };
        });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  async renew(user: AuthenticatedUser, organizationHeader: unknown, rawId: unknown, body: unknown, rawKey: unknown) {
    const deferred = deferredInput(() => {
      const org = scalar.uuid(organizationHeader);
      const id = uuid(rawId);
      const input = bodyRecord(body, ['planId', 'startDate', 'endDate', 'price', 'collectCash', 'pin']);
      const planId = uuid(input.planId);
      const startDate = scalar.date(input.startDate);
      const endDate = scalar.date(input.endDate);
      if (typeof input.price !== 'string' || !/^\d{1,10}\.\d{2}$/.test(input.price)) throw new CustomerDomainError('VALIDATION_ERROR');
      const collectCash = input.collectCash === undefined ? false : scalar.boolean(input.collectCash);
      const pin = collectCash ? (input.pin === undefined ? null : cashPin(input.pin)) : undefined;
      const key = collectCash ? idempotencyKey(rawKey) : '';
      const payload = { planId, startDate, endDate, price: input.price, ...(collectCash ? { collectCash: true } : {}) };
      return { org, id, planId, startDate, endDate, collectCash, pin, key, payload };
    });
    try {
      return await withCashGate(this.db, user, renewOperation(organizationHeader, () => deferred.value().collectCash, this.rbacRollout),
        () => deferred.value().pin, (tx) => cashGatePlan(tx, deferred.value().org, deferred.value().planId), async (tx, scope, gatePlan) => {
          const { id, key, payload, collectCash, planId, startDate, endDate } = deferred.value();
          const cmd = { organizationId: scope.organizationId, actorAuthUserId: user.id, key: id, operation: 'membership.renew' };
          const requestCmd = { ...cmd, key, operation: 'membership-renew.request' };
          const requestPayload = { membershipId: id, ...payload };
          let request: { resourceId?: string; hash: string } | undefined;
          if (collectCash) {
            request = await replay(tx, requestCmd, requestPayload);
            if (request.resourceId) return settled(tx, scope, request.resourceId, true);
          }
          const previous = await replay(tx, cmd, payload);
          if (previous.resourceId) {
            if (request) await recordCommand(tx, requestCmd, request.hash, 'membership', previous.resourceId);
            return settled(tx, scope, previous.resourceId, collectCash);
          }
          const old = await original(tx, scope, id);
          const plan = gatePlan === undefined
            ? (await tx.select().from(membershipPlans).where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId))))[0]
            : gatePlan;
          if (!plan || !plan.isActive || plan.price !== payload.price || startDate <= old.endDate ||
            endDate !== addCalendarDays(calendarAnniversary(startDate, plan.durationMonths), -1)) conflict();
          const [overlap] = await tx.select({ id: memberships.id }).from(memberships).where(and(eq(memberships.organizationId, scope.organizationId),
            eq(memberships.customerId, old.customerId), eq(memberships.membershipPlanId, planId), ne(memberships.status, 'cancelled'),
            lte(memberships.startDate, endDate), gte(memberships.endDate, startDate))).limit(1);
          if (overlap) conflict();
          const renewal = { memberId: old.customerId, siteId: old.siteId, planId, startDate, endDate, status: 'active' } as const;
          const member = await activeMembershipMember(tx, scope, renewal);
          const next = await insertScopedMembership(tx, scope, renewal);
          const free = plan.price === '0.00';
          const period = await createInitialPeriod(tx, scope, cmd, next, member.status,
            free ? (collectCash ? 'Free plan' : 'Formule gratuite') : null);
          const payment = collectCash && !free
            ? await recordCashPayment(tx, scope.organizationId, period.id, period.priceMinor, user.id, next.siteId, period.createdAt)
            : null;
          await recordCommand(tx, cmd, previous.hash, 'membership', next.id);
          if (request) await recordCommand(tx, requestCmd, request.hash, 'membership', next.id);
          if (!collectCash) return { id: next.id, periodId: period.id };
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
