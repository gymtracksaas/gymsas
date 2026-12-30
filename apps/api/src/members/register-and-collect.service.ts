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
import { createMemberNames } from '../customer-domain/validation/resources.js';
import * as scalar from '../customer-domain/validation/scalars.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { idempotencyRequests, membershipPlans, memberships, sites } from '../database/schema/index.js';
import { cashPin, cashPinRequiredColumn, recordCashPayment, withCashGate } from '../payments/cash-code.js';
import { conflict, siteDate } from '../payments/calendar.js';
import { previousRequestColumn, replay, replayDecision, type CommandIdentity } from '../payments/idempotency.js';
import { priceChangeCoGrant } from '../payments/price-change.js';
import { createInitialPeriod } from '../payments/period-command.js';
import { buildImmediateCashReceipt, readCashResult, type CashReceipt } from '../payments/receipt.js';
import { idempotencyKey } from '../payments/validation.js';
import { insertScopedMembership } from '../memberships/memberships-write.service.js';
import {
  collectCoGrant,
  confirmTerms,
  FREE_PLAN_REASON,
  FREE_PRICE,
  membershipEndDate,
  paymentChoice,
  recordUnpaidMembership,
  type MembershipChanged,
} from '../memberships/membership-creation.js';
import { feeChoices, feeDecisionColumn, hasSelectedFees } from '../fees/fee-collection.js';
import { decideInsuranceCollection, insuranceDecisionColumn, recordCollectedInsurance, requireInsuranceCollector } from '../insurance/insurance-payment.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import {
  duplicateWarning,
  possibleDuplicatesColumn,
  recordConfirmedDuplicates,
  type PossibleDuplicates,
} from './possible-duplicates.js';

function registrationPayment(body: Record<string, unknown>) {
  if (Object.hasOwn(body, 'payment')) {
    required(body, ['price', 'startDate', 'endDate']);
    const { pin, price, payment, confirmedVersion, priceChange, offerId, includeInsurance, insuranceVersion, feeSelections, feeVersion, feeAmountMinor } = paymentChoice(body);
    return {
      pin,
      confirmedVersion,
      asked: {
        startDate: scalar.date(body.startDate), endDate: scalar.date(body.endDate), price, payment,
        ...(priceChange ? { priceChange } : {}),
        ...(offerId ? { offerId } : {}),
        ...(includeInsurance === undefined ? {} : { includeInsurance }),
        ...(insuranceVersion === undefined ? {} : { insuranceVersion }),
        ...(feeSelections === undefined ? {} : { feeSelections }), ...(feeVersion === undefined ? {} : { feeVersion, feeAmountMinor }),
      },
    };
  }
  if (['price', 'endDate', 'quoteVersion', 'priceChange', 'offerId', 'includeInsurance', 'insuranceVersion', 'feeSelections', 'feeVersion', 'feeAmountMinor'].some((key) => Object.hasOwn(body, key))) throw new CustomerDomainError('VALIDATION_ERROR');
  return { pin: body.pin === undefined ? null : cashPin(body.pin), confirmedVersion: undefined, asked: undefined };
}

function registerAndCollectBody(value: unknown) {
  const body = bodyRecord(value, [
    'siteId', 'fullName', 'firstName', 'lastName', 'phone', 'email', 'planId', 'startDate', 'endDate',
    'price', 'payment', 'pin', 'confirmedDuplicateIds', 'quoteVersion', 'priceChange', 'offerId', 'includeInsurance', 'insuranceVersion', 'feeSelections', 'feeVersion', 'feeAmountMinor',
  ]);
  required(body, ['siteId', 'planId']);
  const names = createMemberNames(body);
  return {
    siteId: scalar.uuid(body.siteId),
    ...names,
    phone: Object.hasOwn(body, 'phone') ? scalar.phone(body.phone) : null,
    email: Object.hasOwn(body, 'email') ? scalar.email(body.email) : null,
    planId: scalar.uuid(body.planId),
    startDate: body.startDate === undefined ? undefined : scalar.date(body.startDate),
    ...registrationPayment(body),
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
  receipt: CashReceipt | null;
};

const registerLaterCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'membership-plans', permission: 'plans.read' },
  { resource: 'memberships', permission: 'memberships.create' },
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'memberships', permission: 'periods.generate' },
  { resource: 'memberships', permission: 'periods.read' },
];

const registerCoGrants: readonly CustomerPermissionCoGrant[] = [
  ...registerLaterCoGrants,
  collectCoGrant,
];

function registrationCommand(organizationId: string, actorAuthUserId: string, key: string): CommandIdentity {
  return { organizationId, actorAuthUserId, key, operation: 'member.register' };
}

function registrationPayload(body: RegisterAndCollectInput) {
  return {
    siteId: body.siteId,
    fullName: body.fullName,
    firstName: body.firstName,
    lastName: body.lastName,
    phone: body.phone,
    email: body.email,
    planId: body.planId,
    startDate: body.startDate ?? null,
    ...body.asked,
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
    feeDecision: feeDecisionColumn(organizationId, body.siteId, null),
    insuranceDecision: insuranceDecisionColumn(organizationId, { memberId: null, siteId: body.siteId, membershipStartsOn: body.startDate ?? null }),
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
    Promise<RegisterAndCollectResult | PossibleDuplicates | MembershipChanged> {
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
      alsoRequireAcross: () => {
        const { asked } = deferred.value().body;
        if (asked?.payment === 'later' && asked.includeInsurance !== true && !hasSelectedFees(asked)) return registerLaterCoGrants;
        return asked?.priceChange ? [...registerCoGrants, priceChangeCoGrant] : registerCoGrants;
      },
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
              applies: !warned && selection?.plan?.isActive === true && (selection.plan.price !== '0.00' || body.asked?.includeInsurance === true || hasSelectedFees(body.asked)),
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
          if (previous.resourceId) return this.assemble(tx, scope, previous.resourceId, body.asked?.payment === 'later', body.asked?.includeInsurance === true || hasSelectedFees(body.asked));
          if (!selection) throw new CustomerDomainError('FORBIDDEN');
          const { plan } = selection;
          if (!plan || (!body.asked && !plan.isActive)) conflict();
          const warning = duplicateWarning(selection.duplicates, body.confirmedDuplicateIds);
          if (warning) return warning;
          const startDate = body.startDate ?? siteDate(new Date(), selection.timezone);
          const insuranceDecision = decideInsuranceCollection(selection.insuranceDecision, {
            membershipStartsOn: startDate, selected: body.asked?.includeInsurance === true });
          if (!body.asked && insuranceDecision.status === 'due' && insuranceDecision.required) conflict();
          if (!body.asked && feeChoices(selection.feeDecision?.candidates ?? [], true, 'membership').some(fee => fee.required)) conflict();
          const { changed, offer, insurance, fees = [] } = body.asked ? await confirmTerms(tx, plan, body.asked, {
            memberId: null, siteId: body.siteId, confirmedVersion: body.confirmedVersion, insurance: insuranceDecision, feeDecision: selection.feeDecision,
          }) : {};
          if (changed) return changed;
          const collectInsurance = insurance?.status === 'due' && insurance.selected ? insurance : null;
          if (collectInsurance || fees.length) requireInsuranceCollector(scope, body.siteId, this.rbacRollout);
          const endDate = membershipEndDate(startDate, plan.durationMonths);
          const values = memberInsert(organizationId, {
            siteId: body.siteId,
            fullName: body.fullName,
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
            fullName: string;
            firstName: string | null;
            lastName: string | null;
            phone: string | null;
            email: string | null;
            status: 'active' | 'inactive';
            createdAt: Date | string;
            updatedAt: Date | string;
          }>(sql`
            INSERT INTO app.customers (
              organization_id, site_id, full_name, first_name, last_name, phone, email, status
            ) VALUES (
              ${values.organizationId}, ${values.siteId}, ${values.fullName}, ${values.firstName},
              ${values.lastName}, ${values.phone}, ${values.email}, ${values.status}
            )
            RETURNING id, organization_id AS "organizationId", site_id AS "siteId",
              member_number AS "memberNumber", member_code AS "memberCode", full_name AS "fullName",
              first_name AS "firstName", last_name AS "lastName", phone, email, status,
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
            archivedAt: null,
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
          const free = plan.price === FREE_PRICE;
          const period = await runObservedDatabaseTransaction('period_insert',
            () => createInitialPeriod(tx, scope, cmd, membership, member.status, free ? FREE_PLAN_REASON : null,
              [{ command: cmd, hash: previous.hash, resourceType: 'membership', resourceId: membership.id }], offer));
          if (body.asked?.payment === 'later') {
            if (!free) await recordUnpaidMembership(tx, user.id, plan.name, membership, period.priceMinor);
            if (!collectInsurance && !fees.length) return { member: toMember(member), membership: toMembership(membership), periodId: period.id, receipt: null };
          }
          const priceChange = body.asked?.priceChange;
          const payment = collectInsurance || fees.length ? await recordCollectedInsurance(tx, scope, {
            memberId, siteId: body.siteId, periodId: period.id, membershipId: membership.id,
            membershipMinor: period.priceMinor, payMembership: body.asked?.payment === 'cash' && !free,
            insurance: collectInsurance, fees, actorId: user.id, priceChange,
          }) : free
            ? null
            : await recordCashPayment(tx, organizationId, period.id, period.priceMinor, user.id, body.siteId, {
              recordedAt: period.createdAt,
              priceChange: priceChange && { ...priceChange, memberId, membershipId: membership.id },
            });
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
          if (!receipt || (!receipt.exempt && !receipt.paymentId)) return { status: 'unconfirmed' };
          return { status: 'found', receipt };
        }), deferred.validate, budget);
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }

  private async assemble(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string, unpaid = false, insurance = false):
    Promise<RegisterAndCollectResult> {
    const { member, membership, periodId, receipt } = await readCashResult(tx, scope, membershipId, unpaid && insurance);
    return { member: toMember(member), membership: toMembership(membership), periodId, receipt: unpaid && !insurance ? null : receipt };
  }
}
