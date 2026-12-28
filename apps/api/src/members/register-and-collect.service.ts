import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { toMember, toMembership } from '../customer-domain/index.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { memberInsert } from '../customer-domain/persistence/customer-write.js';
import {
  assertCustomerPermission,
  customerPredicate,
  deferredInput,
  withCustomerRead,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import * as scalar from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { idempotencyRequests, membershipPlans, memberships, sites } from '../database/schema/index.js';
import { cashPin, cashPinRequiredColumn, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { addCalendarDays, calendarAnniversary, conflict, siteDate } from '../payments/calendar.js';
import { previousRequestColumn, replay, replayDecision, type CommandIdentity } from '../payments/idempotency.js';
import { createInitialPeriod } from '../payments/period-command.js';
import { buildImmediateCashReceipt, readCashResult, type CashReceipt } from '../payments/receipt.js';
import { idempotencyKey } from '../payments/validation.js';
import { insertScopedMembership } from '../memberships/memberships-write.service.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import {
  duplicateWarning,
  possibleDuplicatesColumn,
  recordConfirmedDuplicates,
  type PossibleDuplicates,
} from './possible-duplicates.js';

function registerAndCollectBody(value: unknown) {
  const body = bodyRecord(value, [
    'siteId', 'firstName', 'lastName', 'phone', 'email', 'planId', 'startDate', 'pin',
    'confirmedDuplicateIds',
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
    ...(Object.hasOwn(body, 'confirmedDuplicateIds')
      ? { confirmedDuplicateIds: scalar.confirmedDuplicateIds(body.confirmedDuplicateIds) }
      : {}),
  };
}
export type RegisterAndCollectInput = ReturnType<typeof registerAndCollectBody>;

type RegistrationReceiptLookup = { status: 'found'; receipt: CashReceipt } | { status: 'unconfirmed' };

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

function registrationCommand(organizationId: string, actorAuthUserId: string, key: string): CommandIdentity {
  return { organizationId, actorAuthUserId, key, operation: 'member.register' };
}

function registrationPayload(body: RegisterAndCollectInput) {
  return {
    siteId: body.siteId,
    firstName: body.firstName,
    lastName: body.lastName,
    phone: body.phone,
    email: body.email,
    planId: body.planId,
    startDate: body.startDate ?? null,
  };
}

async function registerSelection(tx: DatabaseTransaction, scope: CustomerScope, command: CommandIdentity,
  body: RegisterAndCollectInput, rollout: RbacRolloutState) {
  const { organizationId } = command;
  const [selection] = await tx.select({
    cashPinRequired: cashPinRequiredColumn(organizationId),
    previous: previousRequestColumn(command),
    duplicates: possibleDuplicatesColumn(scope, body, rollout),
    siteName: sites.name,
    timezone: sites.timezone,
    plan: membershipPlans,
  }).from(sites)
    .leftJoin(membershipPlans, and(eq(membershipPlans.organizationId, sites.organizationId),
      eq(membershipPlans.id, body.planId)))
    .where(and(eq(sites.organizationId, organizationId), eq(sites.id, body.siteId)));
  return selection;
}

@Injectable()
export class RegisterAndCollectService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async registerAndCollect(user: AuthenticatedUser, organizationHeader: unknown, rawKey: unknown, input: unknown):
    Promise<RegisterAndCollectResult | PossibleDuplicates> {
    const deferred = deferredInput(() => ({
      organizationId: scalar.uuid(organizationHeader),
      body: registerAndCollectBody(input),
      key: idempotencyKey(rawKey),
    }));
    const operation: CustomerOperation = {
      organizationHeader,
      resource: 'members',
      permission: 'members.create',
      alsoRequire: 'members.read',
      alsoRequireAcross: registerCoGrants,
      rbacRollout: this.rbacRollout,
      resolveSiteId: () => deferred.value().body.siteId,
    };
    try {
      return await withCashGate(this.database, user, operation, () => deferred.value().body.pin,
        {
          withPolicy: async (tx, scope) => {
            const { organizationId, body, key } = deferred.value();
            const command = registrationCommand(organizationId, user.id, key);
            const selection = await registerSelection(tx, scope, command, body, this.rbacRollout);
            const warned = selection?.previous === null
              && duplicateWarning(selection.duplicates, body.confirmedDuplicateIds) !== undefined;
            return {
              pinRequired: selection?.cashPinRequired === true,
              applies: !warned && selection?.plan?.isActive === true && selection.plan.price !== '0.00',
              value: selection ?? null,
            };
          },
        },
        async (tx, scope, gateSelection) => {
          const { organizationId, body, key } = deferred.value();
          const cmd = registrationCommand(scope.organizationId, user.id, key);
          const payload = registrationPayload(body);
          const selection = gateSelection === undefined
            ? await registerSelection(tx, scope, cmd, body, this.rbacRollout)
            : gateSelection;
          const previous = selection
            ? replayDecision(selection.previous, payload)
            : await runObservedDatabaseTransaction('idempotency_replay', () => replay(tx, cmd, payload));
          if (previous.resourceId) return this.assemble(tx, scope, previous.resourceId);
          if (!selection) throw new CustomerDomainError('FORBIDDEN');
          const startDate = body.startDate ?? siteDate(new Date(), selection.timezone);
          const { plan } = selection;
          if (!plan || !plan.isActive) conflict();
          const warning = duplicateWarning(selection.duplicates, body.confirmedDuplicateIds);
          if (warning) return warning;
          const endDate = addCalendarDays(calendarAnniversary(startDate, plan.durationMonths), -1);
          const values = memberInsert(organizationId, {
            siteId: body.siteId,
            firstName: body.firstName,
            lastName: body.lastName,
            phone: body.phone,
            email: body.email,
            status: 'active',
          });
          const [inserted] = await runObservedDatabaseTransaction('member_insert', () => tx.execute<{
            id: string;
            organizationId: string;
            siteId: string;
            memberNumber: bigint | string;
            memberCode: number;
            firstName: string;
            lastName: string;
            phone: string | null;
            email: string | null;
            status: 'active' | 'inactive';
            createdAt: Date | string;
            updatedAt: Date | string;
          }>(sql`
            INSERT INTO app.customers (
              organization_id, site_id, first_name, last_name, phone, email, status
            ) VALUES (
              ${values.organizationId}, ${values.siteId}, ${values.firstName},
              ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
            )
            RETURNING id, organization_id AS "organizationId", site_id AS "siteId",
              member_number AS "memberNumber", member_code AS "memberCode", first_name AS "firstName",
              last_name AS "lastName", phone, email, status,
              created_at AS "createdAt", updated_at AS "updatedAt"
          `));
          const memberId = inserted?.id;
          if (typeof memberId !== 'string') throw new CustomerDomainError('INTERNAL_ERROR');
          if (inserted.siteId !== body.siteId || inserted.status !== 'active') conflict();
          await recordConfirmedDuplicates(tx, {
            organizationId, siteId: body.siteId, memberId, actorAuthUserId: user.id,
          }, selection.duplicates, body.confirmedDuplicateIds);
          const member = {
            ...inserted,
            memberNumber: BigInt(inserted.memberNumber),
            photoVersion: null,
            createdAt: inserted.createdAt instanceof Date ? inserted.createdAt : new Date(inserted.createdAt),
            updatedAt: inserted.updatedAt instanceof Date ? inserted.updatedAt : new Date(inserted.updatedAt),
          };
          const membership = await runObservedDatabaseTransaction('membership_insert', () => insertScopedMembership(tx, scope, {
            memberId,
            siteId: body.siteId,
            planId: body.planId,
            startDate,
            endDate,
            status: 'active',
          }));
          const free = plan.price === '0.00';
          const period = await runObservedDatabaseTransaction('period_insert',
            () => createInitialPeriod(tx, scope, cmd, membership, member.status, free ? 'Free plan' : null,
              [{ command: cmd, hash: previous.hash, resourceType: 'membership', resourceId: membership.id }]));
          const payment = free
            ? null
            : await recordCashPayment(tx, organizationId, period.id, period.priceMinor, user.id, body.siteId, period.createdAt);
          return {
            member: toMember(member),
            membership: toMembership(membership),
            periodId: period.id,
            receipt: buildImmediateCashReceipt({
              member,
              site: { id: body.siteId, name: selection.siteName },
              plan,
              membership,
              period,
              payment,
            }),
          };
        }, deferred.validate);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  async lookupReceipt(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    rawKey: unknown,
    budget?: IdentityReadBudget,
  ): Promise<RegistrationReceiptLookup> {
    const deferred = deferredInput(() => idempotencyKey(rawKey));
    const operation: CustomerOperation = {
      organizationHeader,
      resource: 'members',
      permission: 'members.read',
      alsoRequireAcross: registerCoGrants,
      rbacRollout: this.rbacRollout,
    };
    try {
      return await withCustomerRead<RegistrationReceiptLookup>(this.database, user, operation, (tx, scope) =>
        runObservedDatabaseTransaction<RegistrationReceiptLookup>('registration_receipt_lookup', async () => {
          const [record] = await tx.select({ id: memberships.id, siteId: memberships.siteId })
            .from(idempotencyRequests)
            .leftJoin(memberships, and(eq(memberships.id, idempotencyRequests.resourceId), customerPredicate(scope, memberships)))
            .where(and(
              eq(idempotencyRequests.organizationId, scope.organizationId),
              eq(idempotencyRequests.actorAuthUserId, user.id),
              eq(idempotencyRequests.operation, 'member.register'),
              eq(idempotencyRequests.idempotencyKey, deferred.value()),
              eq(idempotencyRequests.resourceType, 'membership'),
            ))
            .limit(1);
          if (!record) return { status: 'unconfirmed' };
          if (record.id === null || record.siteId === null) throw new CustomerDomainError('NOT_FOUND');
          assertCustomerPermission(scope, { resource: 'members', permission: 'members.create', siteId: record.siteId }, true, this.rbacRollout);
          assertCustomerPermission(scope, { resource: 'members', permission: 'members.read', siteId: record.siteId }, false, this.rbacRollout);
          const { receipt } = await this.assemble(tx, scope, record.id);
          if (!receipt.exempt && !receipt.paymentId) return { status: 'unconfirmed' };
          return { status: 'found', receipt };
        }), deferred.validate, budget);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async assemble(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string):
    Promise<RegisterAndCollectResult> {
    const { member, membership, periodId, receipt } = await readCashResult(tx, scope, membershipId);
    return { member: toMember(member), membership: toMembership(membership), periodId, receipt };
  }
}
