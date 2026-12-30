import { and, eq, gte, lte, ne } from 'drizzle-orm';
import { recordAuditEvent } from '../admin-provisioning/admin-audit.service.js';
import type { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { invalidRequest } from '../customer-domain/errors/customer-domain.error.js';
import {
  customerPredicate,
  type CustomerOperation,
  type CustomerPermissionCoGrant,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { enumValue, price, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { membershipPeriods, membershipPlans, memberships } from '../database/schema/index.js';
import { quotedOffers, readPlanOffers, type PlanOffer, type QuotedOffer } from '../offers/plan-offers.js';
import { addCalendarDays, calendarAnniversary, conflict } from '../payments/calendar.js';
import { cashPin } from '../payments/cash-code.js';
import { priceChangeCoGrant, priceChangeInput } from '../payments/price-change.js';
import { minorUnits, planQuote, quoteDiffers, type Quote } from '../payments/quote.js';
import { currentPeriodFirst, readCashResult, type CashReceipt } from '../payments/receipt.js';
import { quoteVersion } from '../payments/validation.js';

type PaymentChoice = 'cash' | 'later';
type Plan = typeof membershipPlans.$inferSelect;

export const FREE_PLAN_REASON = 'Free plan';
export const FREE_PRICE = '0.00';

export type MembershipChanged = {
  membershipChanged: {
    planId: string;
    planName: string;
    price: string;
    startDate: string;
    endDate: string;
    planActive: boolean;
    siteId: string;
    quote: Quote;
    offerId?: string | null;
    offers?: QuotedOffer[];
  };
};

export type RecordedMembership = { id: string; periodId: string; receipt: CashReceipt | null };

const creationCoGrants: readonly CustomerPermissionCoGrant[] = [
  { resource: 'memberships', permission: 'memberships.read' },
  { resource: 'memberships', permission: 'periods.read' },
  { resource: 'members', permission: 'members.read' },
  { resource: 'membership-plans', permission: 'plans.read' },
];

export const collectCoGrant: CustomerPermissionCoGrant = { resource: 'memberships', permission: 'payments.collect' };

export function cashCoGrants({ cash, priceChanged }: { cash: boolean; priceChanged: boolean }): CustomerPermissionCoGrant[] {
  return [...(cash ? [collectCoGrant] : []), ...(priceChanged ? [priceChangeCoGrant] : [])];
}

export function membershipCreationOperation(
  organizationHeader: unknown,
  paid: () => { cash: boolean; priceChanged: boolean },
  rbacRollout: RbacRolloutState,
): CustomerOperation {
  return {
    organizationHeader,
    resource: 'memberships',
    permission: 'memberships.create',
    alsoRequire: 'periods.generate',
    alsoRequireAcross: () => [...creationCoGrants, ...cashCoGrants(paid())],
    rbacRollout,
  };
}

export function paymentChoice(body: Record<string, unknown>) {
  const payment = enumValue(['cash', 'later'] as const)(body.payment);
  if (payment === 'later' && (Object.hasOwn(body, 'pin') || Object.hasOwn(body, 'priceChange'))) invalidRequest();
  const givenPin = body.pin === undefined ? null : cashPin(body.pin);
  const normalPrice = price(body.price);
  const confirmedVersion = quoteVersion(body.quoteVersion);
  const offerId = body.offerId === undefined ? undefined : uuid(body.offerId);
  if (offerId !== undefined && (confirmedVersion === undefined || Object.hasOwn(body, 'priceChange'))) invalidRequest();
  return {
    payment, price: normalPrice, ...priceChangeInput(body, minorUnits(normalPrice)), ...(offerId ? { offerId } : {}),
    pin: payment === 'later' ? undefined : givenPin, confirmedVersion,
  };
}

export function isMembershipChanged(answer: object): answer is MembershipChanged {
  return 'membershipChanged' in answer;
}

export function membershipEndDate(startDate: string, durationMonths: number): string {
  return addCalendarDays(calendarAnniversary(startDate, durationMonths), -1);
}

type AskedTerms = { startDate: string; endDate: string; price: string };
type TermsContext = { siteId: string; renewedMemberId?: string; moved?: boolean; confirmedVersion?: string };

const quoteHolder = ({ siteId, renewedMemberId }: TermsContext) =>
  renewedMemberId === undefined ? undefined : { memberId: renewedMemberId, siteId };

export function changedMembership(
  plan: Plan,
  asked: AskedTerms,
  context: TermsContext,
  offer?: QuotedOffer,
): MembershipChanged | undefined {
  const { siteId, moved = false, confirmedVersion } = context;
  const endDate = membershipEndDate(asked.startDate, plan.durationMonths);
  const quote = offer?.quote ?? planQuote(plan, quoteHolder(context));
  if (!moved && plan.isActive && plan.price === asked.price && endDate === asked.endDate
    && !quoteDiffers(quote, confirmedVersion)) return undefined;
  return {
    membershipChanged: {
      planId: plan.id,
      planName: plan.name,
      price: plan.price,
      startDate: asked.startDate,
      endDate,
      planActive: plan.isActive,
      siteId,
      quote,
    },
  };
}

export async function confirmTerms(
  tx: DatabaseTransaction,
  plan: Plan,
  asked: AskedTerms & { offerId?: string },
  context: TermsContext & { memberId: string | null },
): Promise<{ changed?: MembershipChanged; offer?: PlanOffer }> {
  const { offerId } = asked;
  if (offerId === undefined && !changedMembership(plan, asked, context)) return {};
  const { siteId, memberId } = context;
  const offers = quotedOffers(plan, quoteHolder(context),
    await readPlanOffers(tx, { organizationId: plan.organizationId, siteId, memberId }, plan.id));
  const offer = offers.find(({ id }) => id === offerId);
  const changed = changedMembership(plan, asked, context, offer);
  if (!changed) return { offer };
  return { changed: { membershipChanged: { ...changed.membershipChanged, offerId: offer?.id ?? null, offers } } };
}

export async function readPlan(tx: DatabaseTransaction, scope: CustomerScope, planId: string): Promise<Plan | null> {
  const [plan] = await tx.select().from(membershipPlans)
    .where(and(customerPredicate(scope, membershipPlans), eq(membershipPlans.id, planId)));
  return plan ?? null;
}

export async function refuseOverlap(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  asked: { memberId: string; planId: string; startDate: string; endDate: string },
): Promise<void> {
  const [overlap] = await tx.select({ id: memberships.id }).from(memberships).where(and(
    eq(memberships.organizationId, scope.organizationId),
    eq(memberships.customerId, asked.memberId),
    eq(memberships.membershipPlanId, asked.planId),
    ne(memberships.status, 'cancelled'),
    lte(memberships.startDate, asked.endDate),
    gte(memberships.endDate, asked.startDate),
  )).limit(1);
  if (overlap) conflict();
}

export async function recordUnpaidMembership(
  tx: DatabaseTransaction,
  actorAuthUserId: string,
  planName: string,
  membership: typeof memberships.$inferSelect,
  owedMinor: string,
): Promise<void> {
  await recordAuditEvent(tx, {
    actorAuthUserId,
    eventType: 'membership.recorded_unpaid',
    organizationId: membership.organizationId,
    resourceType: 'membership',
    resourceId: membership.id,
    metadata: membershipTerms(planName, membership, owedMinor),
    history: { category: 'membership', siteId: membership.siteId, memberId: membership.customerId },
  });
}

export function membershipTerms(
  planName: string,
  membership: Pick<typeof memberships.$inferSelect, 'priceMinor' | 'startDate' | 'endDate'>,
  owedMinor = membership.priceMinor.toString(),
) {
  return {
    planName,
    priceMinor: owedMinor,
    startDate: membership.startDate,
    endDate: membership.endDate,
  };
}

export async function firstPeriodId(tx: DatabaseTransaction, scope: CustomerScope, membershipId: string): Promise<string> {
  const [period] = await tx.select({ id: membershipPeriods.id }).from(membershipPeriods)
    .where(and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.membershipId, membershipId)))
    .orderBy(...currentPeriodFirst()).limit(1);
  if (!period) conflict();
  return period.id;
}

export async function recordedMembership(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  membershipId: string,
  payment: PaymentChoice,
): Promise<RecordedMembership> {
  if (payment === 'later') {
    return { id: membershipId, periodId: await firstPeriodId(tx, scope, membershipId), receipt: null };
  }
  const { periodId, receipt } = await readCashResult(tx, scope, membershipId);
  if (!receipt.exempt && receipt.paymentId === null) conflict();
  return { id: membershipId, periodId, receipt };
}
