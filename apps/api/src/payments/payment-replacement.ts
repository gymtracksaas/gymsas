import { randomUUID } from 'node:crypto';
import { and, eq, sql } from 'drizzle-orm';
import { CustomerDomainError, invalidRequest, type CustomerErrorCode } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { bodyRecord, required } from '../customer-domain/validation/body.js';
import { date, price, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { membershipPeriods, memberships } from '../database/schema/index.js';
import {
  changedMembership,
  FREE_PRICE,
  isMembershipChanged,
  membershipEndDate,
  readPlan,
  refuseOverlap,
  type MembershipChanged,
} from '../memberships/membership-creation.js';
import { insertScopedMembership, membershipMember, requireActiveMember } from '../memberships/memberships-write.service.js';
import { addCalendarDays, conflict } from './calendar.js';
import { cashPin, recordCashPayment } from './cash-code.js';
import { readPayment } from './financial-read.service.js';
import { recordCommands, type CommandIdentity } from './idempotency.js';
import { createInitialPeriod } from './period-command.js';
import { minorUnits } from './quote.js';

type Payment = Awaited<ReturnType<typeof readPayment>>;
type Terms = { planId: string; startDate: string; endDate: string; price: string };
type ReplacementPayload = Terms & { paymentId: string; heldMinor: string };
type PayablePeriod = { id: string; siteId: string; priceMinor: string; recordedAt: Date };

export type PaymentReplacement = { payment: Payment; replaced: Payment };

const linkErrors = {
  denied: 'FORBIDDEN',
  inactive: 'ORGANIZATION_NOT_ACTIVE',
  not_found: 'NOT_FOUND',
  conflict: 'BUSINESS_CONFLICT',
} as const satisfies Record<string, CustomerErrorCode>;

function heldMoney(value: unknown): string {
  if (typeof value !== 'string' || !/^(0|[1-9]\d{0,17})$/.test(value)) invalidRequest();
  return value;
}

export function replacementInput(paymentId: string, input: unknown): { payload: ReplacementPayload; pin: string | null } {
  const body = bodyRecord(input, ['planId', 'startDate', 'endDate', 'price', 'heldMinor', 'pin']);
  required(body, ['planId', 'startDate', 'endDate', 'price', 'heldMinor']);
  return {
    payload: {
      paymentId,
      planId: uuid(body.planId),
      startDate: date(body.startDate),
      endDate: date(body.endDate),
      price: price(body.price),
      heldMinor: heldMoney(body.heldMinor),
    },
    pin: body.pin === undefined ? null : cashPin(body.pin),
  };
}

async function cancelledPeriod(tx: DatabaseTransaction, scope: CustomerScope, periodId: string) {
  const [row] = await tx.select({
    period: membershipPeriods,
    membership: memberships,
    settled: sql<boolean>`EXISTS (
      SELECT 1 FROM app.period_settlements AS settlement
      WHERE settlement.organization_id = ${membershipPeriods.organizationId}
        AND settlement.membership_period_id = ${membershipPeriods.id}
    )`,
    hasAmount: sql<boolean>`EXISTS (
      SELECT 1 FROM app.membership_periods AS other
      WHERE other.organization_id = ${memberships.organizationId}
        AND other.membership_id = ${memberships.id}
        AND other.status <> 'cancelled'
    )`,
  }).from(membershipPeriods)
    .innerJoin(memberships, and(
      eq(memberships.organizationId, membershipPeriods.organizationId), eq(memberships.id, membershipPeriods.membershipId),
    ))
    .where(and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.id, periodId)));
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return row;
}

function requireSameTerms(
  asked: Terms,
  owed: { planId: string; startDate: string; endDate: string; priceMinor: bigint },
): void {
  if (asked.planId !== owed.planId || asked.startDate !== owed.startDate || asked.endDate !== owed.endDate
    || minorUnits(asked.price) !== owed.priceMinor) conflict();
}

async function linkReplacement(tx: DatabaseTransaction, organizationId: string, payload: ReplacementPayload): Promise<string> {
  const id = randomUUID();
  const [row] = await tx.execute<{ state: 'linked' | keyof typeof linkErrors }>(sql`
    SELECT private.link_payment_replacement(
      ${organizationId}::uuid, ${payload.paymentId}::uuid, ${id}::uuid, ${payload.heldMinor}::bigint
    ) AS state
  `);
  if (!row) throw new CustomerDomainError('INTERNAL_ERROR');
  if (row.state !== 'linked') throw new CustomerDomainError(linkErrors[row.state]);
  return id;
}

export async function readReplacement(tx: DatabaseTransaction, scope: CustomerScope, id: string): Promise<PaymentReplacement> {
  const payment = await readPayment(tx, scope, id);
  if (payment.replacesPaymentId === null) throw new CustomerDomainError('INTERNAL_ERROR');
  return { payment, replaced: await readPayment(tx, scope, payment.replacesPaymentId) };
}

async function payAgain(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  command: CommandIdentity,
  { payload, memberId, periodId }: { payload: ReplacementPayload; memberId: string; periodId: string },
): Promise<PayablePeriod | MembershipChanged> {
  const { period, membership, settled, hasAmount } = await cancelledPeriod(tx, scope, periodId);
  if (period.status !== 'cancelled') {
    if (settled) conflict();
    requireSameTerms(payload, {
      planId: membership.membershipPlanId,
      startDate: period.startsOn,
      endDate: addCalendarDays(period.endsOnExclusive, -1),
      priceMinor: period.priceMinor,
    });
    return { id: period.id, siteId: period.siteId, priceMinor: period.priceMinor.toString(), recordedAt: new Date() };
  }

  const member = await membershipMember(tx, scope, memberId);
  requireActiveMember(member, member.siteId);
  const open = async (agreement: typeof memberships.$inferSelect): Promise<PayablePeriod> => {
    const { id, priceMinor, createdAt } = await createInitialPeriod(tx, scope, command, agreement, member.status, null);
    return { id, siteId: agreement.siteId, priceMinor, recordedAt: createdAt };
  };
  if (membership.status !== 'cancelled') {
    if (hasAmount || membership.endDate !== membershipEndDate(membership.startDate, membership.intervalMonths)) conflict();
    requireSameTerms(payload, {
      planId: membership.membershipPlanId,
      startDate: membership.startDate,
      endDate: membership.endDate,
      priceMinor: membership.priceMinor,
    });
    return open(membership);
  }

  const { planId, startDate, endDate } = payload;
  const plan = await readPlan(tx, scope, planId);
  if (!plan) throw new CustomerDomainError('NOT_FOUND');
  const changed = changedMembership(plan, payload, { siteId: member.siteId });
  if (changed) return changed;
  if (plan.price === FREE_PRICE) conflict();
  await refuseOverlap(tx, scope, { memberId, planId, startDate, endDate });
  return open(await insertScopedMembership(tx, scope, {
    memberId, siteId: member.siteId, planId, startDate, endDate, status: 'active',
  }));
}

export async function replacePayment(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  { command, hash, payload }: { command: CommandIdentity; hash: string; payload: ReplacementPayload },
): Promise<PaymentReplacement | MembershipChanged> {
  const first = await readPayment(tx, scope, payload.paymentId);
  const { memberId, membershipPeriodId, reversal, replacedByPaymentId, collectedSiteId } = first;
  if (first.insuranceAmountMinor || first.fees?.length || !reversal || replacedByPaymentId !== null || memberId === null || membershipPeriodId === null) conflict();
  const period = await payAgain(tx, scope, command, { payload, memberId, periodId: membershipPeriodId });
  if (isMembershipChanged(period)) return period;
  if (payload.heldMinor !== '0' && period.siteId !== collectedSiteId) conflict();

  const id = await linkReplacement(tx, scope.organizationId, payload);
  await recordCashPayment(tx, scope.organizationId, period.id, period.priceMinor, command.actorAuthUserId, period.siteId,
    { id, recordedAt: period.recordedAt });
  const answer = await readReplacement(tx, scope, id);
  await recordCommands(tx, [{
    command,
    hash,
    resourceType: 'payment',
    resourceId: id,
    metadata: {
      amountMinor: period.priceMinor,
      membershipId: answer.payment.membershipId,
      replacedPaymentId: payload.paymentId,
    },
    history: { category: 'payment', siteId: period.siteId, memberId },
  }]);
  return answer;
}
