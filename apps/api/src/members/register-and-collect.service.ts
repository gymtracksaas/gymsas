import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { toMember, toMembership } from '../customer-domain/index.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { memberInsert } from '../customer-domain/persistence/customer-write.js';
import {
  customerPredicate,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import * as scalar from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { customers, membershipPeriods, membershipPlans, memberships, sites } from '../database/schema/index.js';
import { cashPin, cashGateApplies, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { addCalendarDays, calendarAnniversary, conflict, siteDate } from '../payments/calendar.js';
import { recordCommand, replay } from '../payments/idempotency.js';
import { insertPeriod } from '../payments/period-command.js';
import { readCashReceipt, type CashReceipt } from '../payments/receipt.js';
import { idempotencyKey } from '../payments/validation.js';
import { insertScopedMembership } from '../memberships/memberships-write.service.js';

function registerAndCollectBody(value: unknown) {
  const body = bodyRecord(value, [
    'siteId', 'firstName', 'lastName', 'phone', 'email', 'planId', 'startDate', 'pin',
  ]);
  required(body, ['siteId', 'firstName', 'lastName', 'planId']);
  return {
    siteId: scalar.uuid(body.siteId),
    firstName: scalar.memberName(body.firstName),
    lastName: scalar.memberName(body.lastName),
    phone: Object.hasOwn(body, 'phone') ? scalar.phone(body.phone) : null,
    email: Object.hasOwn(body, 'email') ? scalar.email(body.email) : null,
    planId: scalar.uuid(body.planId),
    startDate: body.startDate === undefined ? undefined : scalar.date(body.startDate),
    pin: body.pin === undefined ? null : cashPin(body.pin),
  };
}
export type RegisterAndCollectInput = ReturnType<typeof registerAndCollectBody>;

export type RegisterAndCollectResult = {
  member: ReturnType<typeof toMember>;
  membership: ReturnType<typeof toMembership>;
  periodId: string;
  receipt: CashReceipt;
};

const registerCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'membership-plans', permission: 'plans.read' },
  { resource: 'memberships', permission: 'memberships.create' },
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'memberships', permission: 'periods.generate' },
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'memberships', permission: 'payments.collect' },
];

async function firstPeriodId(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string) {
  const [period] = await tx.select({ id: membershipPeriods.id }).from(membershipPeriods)
    .where(and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.membershipId, membershipId)))
    .orderBy(asc(membershipPeriods.startsOn))
    .limit(1);
  if (!period) conflict();
  return period.id;
}

@Injectable()
export class RegisterAndCollectService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async registerAndCollect(user: AuthenticatedUser, organizationId: string, rawKey: unknown, input: unknown):
    Promise<RegisterAndCollectResult> {
    const body = registerAndCollectBody(input);
    const key = idempotencyKey(rawKey);
    const operation: CustomerOperation = {
      organizationHeader: organizationId,
      resource: 'members',
      permission: 'members.create',
      alsoRequire: 'members.read',
      alsoRequireAcross: registerCoGrants,
      rbacRollout: this.rbacRollout,
      siteId: body.siteId,
    };
    try {
      return await withCashGate(this.database, user, organizationId, operation, body.pin,
        (tx) => cashGateApplies(tx, organizationId, body.planId),
        async (tx, scope) => {
          const cmd = {
            organizationId: organizationId,
            actorAuthUserId: user.id,
            key,
            operation: 'member.register',
          };
          const payload = {
            siteId: body.siteId,
            firstName: body.firstName,
            lastName: body.lastName,
            phone: body.phone,
            email: body.email,
            planId: body.planId,
            startDate: body.startDate ?? null,
          };
          const previous = await replay(tx, cmd, payload);
          if (previous.resourceId) return this.assemble(tx, scope, previous.resourceId);
          const [selection] = await tx.select({ timezone: sites.timezone, plan: membershipPlans }).from(sites)
            .leftJoin(membershipPlans, and(eq(membershipPlans.organizationId, sites.organizationId),
              eq(membershipPlans.id, body.planId)))
            .where(and(eq(sites.organizationId, organizationId), eq(sites.id, body.siteId)));
          if (!selection) throw new CustomerDomainError('FORBIDDEN');
          const startDate = body.startDate ?? siteDate(new Date(), selection.timezone);
          const { plan } = selection;
          if (!plan || !plan.isActive) conflict();
          const endDate = addCalendarDays(calendarAnniversary(startDate, plan.durationMonths), -1);
          const values = memberInsert(organizationId, {
            siteId: body.siteId,
            firstName: body.firstName,
            lastName: body.lastName,
            phone: body.phone,
            email: body.email,
            status: 'active',
          });
          const [inserted] = await tx.execute(sql`
            INSERT INTO app.customers (
              organization_id, site_id, first_name, last_name, phone, email, status
            ) VALUES (
              ${values.organizationId}, ${values.siteId}, ${values.firstName},
              ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
            )
            RETURNING id
          `);
          const memberId = inserted?.['id'];
          if (typeof memberId !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
          const [memberRow] = await tx.select().from(customers)
            .where(and(customerPredicate(scope, customers), eq(customers.id, memberId)));
          if (!memberRow) throw new CustomerDomainError('INTERNAL_ERROR');
          if (memberRow.siteId !== body.siteId || memberRow.status !== 'active') conflict();
          const membership = await insertScopedMembership(tx, scope, {
            memberId,
            siteId: body.siteId,
            planId: body.planId,
            startDate,
            endDate,
            status: 'active',
          });
          const free = plan.price === '0.00';
          const periodCommand = { ...cmd, key: membership.id, operation: 'membership-period.create' };
          const periodInput = { membershipId: membership.id, periodIndex: 0, exemptReason: free ? 'Free plan' : null };
          const periodRequest = await replay(tx, periodCommand, periodInput);
          if (periodRequest.resourceId) conflict();
          const period = await insertPeriod(tx, scope, periodCommand, periodInput, periodRequest.hash,
            membership, memberRow.status);
          if (!free) await recordCashPayment(tx, organizationId, period.id, period.priceMinor, user.id, body.siteId);
          await recordCommand(tx, cmd, previous.hash, 'membership', membership.id);
          return {
            member: toMember(memberRow),
            membership: toMembership(membership),
            periodId: period.id,
            receipt: await readCashReceipt(tx, scope, membership.id),
          };
        });
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async assemble(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string):
    Promise<RegisterAndCollectResult> {
    const [membershipRow] = await tx.select().from(memberships)
      .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)));
    if (!membershipRow) throw new CustomerDomainError('NOT_FOUND');
    const [memberRow] = await tx.select().from(customers)
      .where(and(customerPredicate(scope, customers), eq(customers.id, membershipRow.customerId)));
    if (!memberRow) throw new CustomerDomainError('NOT_FOUND');
    return {
      member: toMember(memberRow),
      membership: toMembership(membershipRow),
      periodId: await firstPeriodId(tx, scope, membershipId),
      receipt: await readCashReceipt(tx, scope, membershipId),
    };
  }
}
