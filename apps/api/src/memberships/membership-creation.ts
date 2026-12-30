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
import { boolean, enumValue, price, uuid } from '../customer-domain/validation/scalars.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import { membershipPeriods, membershipPlans, memberships } from '../database/schema/index.js';
import { quotedOffers, readPlanOffers, type PlanOffer, type QuotedOffer } from '../offers/plan-offers.js';
import { addCalendarDays, calendarAnniversary, conflict } from '../payments/calendar.js';
import { cashPin } from '../payments/cash-code.js';
import { priceChangeCoGrant, priceChangeInput } from '../payments/price-change.js';
import { minorUnits, planQuote, quoteDiffers, type Quote } from '../payments/quote.js';
import { currentPeriodFirst, readCashResult, type CashReceipt } from '../payments/receipt.js';
import { quoteVersion } from '../payments/validation.js';
import { insuranceConfirmation, type InsuranceCollection } from '../insurance/insurance-collection.js';
import { feeChoices, feeConfirmation, hasSelectedFees, parseFeeSelection, selectFees, type FeeDecision, type FeeFields, type FeeConfirmation, type PaidFee } from '../fees/fee-collection.js';
import { payloadHash } from '../payments/idempotency.js';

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
    feeConfirmation?: FeeConfirmation;
    insuranceConfirmation?: NonNullable<ReturnType<typeof insuranceConfirmation>>;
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
  const fees = parseFeeSelection(body);
  const payment = enumValue(['cash', 'later'] as const)(body.payment);
  const includeInsurance = body.includeInsurance === undefined ? undefined : boolean(body.includeInsurance);
  const insuranceVersion = quoteVersion(body.insuranceVersion);
  if (insuranceVersion !== undefined && includeInsurance === undefined) invalidRequest();
  if (payment === 'later' && ((Object.hasOwn(body, 'pin') && includeInsurance !== true && !hasSelectedFees(fees)) || Object.hasOwn(body, 'priceChange'))) invalidRequest();
  const givenPin = body.pin === undefined ? null : cashPin(body.pin);
  const normalPrice = price(body.price);
  const confirmedVersion = quoteVersion(body.quoteVersion);
  const offerId = body.offerId === undefined ? undefined : uuid(body.offerId);
  if (offerId !== undefined && (confirmedVersion === undefined || Object.hasOwn(body, 'priceChange'))) invalidRequest();
  return {
    payment, price: normalPrice, ...priceChangeInput(body, minorUnits(normalPrice)), ...(offerId ? { offerId } : {}),
    pin: payment === 'later' && !includeInsurance && !hasSelectedFees(fees) ? undefined : givenPin, confirmedVersion, ...fees,
    ...(includeInsurance === undefined ? {} : { includeInsurance }),
    ...(insuranceVersion === undefined ? {} : { insuranceVersion }),
  };
}

export function isMembershipChanged(answer: object): answer is MembershipChanged {
  return 'membershipChanged' in answer;
}

export function membershipEndDate(startDate: string, durationMonths: number): string {
  return addCalendarDays(calendarAnniversary(startDate, durationMonths), -1);
}

type AskedTerms = { startDate: string; endDate: string; price: string };
type InsuranceAsked = FeeFields & { payment?: PaymentChoice; includeInsurance?: boolean; insuranceVersion?: string;
  priceChange?: { price: string; reason: string } };
type ConfirmedTerms = { changed?: MembershipChanged; offer?: PlanOffer; insurance?: InsuranceCollection; fees?: PaidFee[] };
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
  asked: AskedTerms & InsuranceAsked & { offerId?: string },
  context: TermsContext & { memberId: string | null; insurance?: InsuranceCollection; feeDecision?: FeeDecision | null },
): Promise<ConfirmedTerms> {
  const { offerId } = asked;
  const { siteId, memberId } = context;
  const readOffers = async () => quotedOffers(plan, quoteHolder(context),
    await readPlanOffers(tx, { organizationId: plan.organizationId, siteId, memberId }, plan.id));
  if (offerId === undefined && !changedMembership(plan, asked, context)) {
    const confirmed = confirmExtras(plan, asked, context);
    return confirmed.changed ? answerWithOffers(confirmed.changed, undefined, await readOffers()) : confirmed;
  }
  const offers = await readOffers();
  const offer = offers.find(({ id }) => id === offerId);
  const changed = changedMembership(plan, asked, context, offer);
  if (changed) return answerWithOffers(changed, offer, offers);
  const confirmed = confirmExtras(plan, asked, context, offer);
  return confirmed.changed ? answerWithOffers(confirmed.changed, offer, offers) : { ...confirmed, offer };
}

function answerWithOffers({ membershipChanged }: MembershipChanged, offer: QuotedOffer | undefined, offers: QuotedOffer[]): ConfirmedTerms {
  return { changed: { membershipChanged: { ...membershipChanged, offerId: offer?.id ?? null, offers } } };
}

function confirmExtras(plan: Plan, asked: AskedTerms & InsuranceAsked, context: TermsContext & {
  memberId: string | null; insurance?: InsuranceCollection; feeDecision?: FeeDecision | null;
}, offer?: QuotedOffer): ConfirmedTerms {
  const insured = confirmInsurance(plan, asked, context, offer);
  const decision = context.feeDecision;
  const quote = planQuote(plan, quoteHolder(context), offer);
  const confirmation = feeConfirmation(feeChoices(decision?.candidates ?? [], decision?.first === true, 'membership'), {
    memberId: context.memberId, siteId: context.siteId, startDate: asked.startDate, endDate: asked.endDate,
    payment: asked.payment, priceChange: asked.priceChange, membershipVersion: quote.version,
  });
  const fees = selectFees(confirmation, asked);
  if (!insured.changed && !('changed' in fees)) return { ...insured, fees: fees.lines };
  const change = insured.changed ?? changedMembership(plan, asked, { ...context, moved: true });
  if (!change) invalidRequest();
  const insuranceChange = insured.changed ?? (context.insurance?.status === 'due'
    ? confirmInsurance(plan, { ...asked, insuranceVersion: '' }, context, offer).changed : undefined);
  return { changed: { membershipChanged: {
    ...change.membershipChanged, quote,
    ...(insuranceChange?.membershipChanged.insuranceConfirmation ? { insuranceConfirmation: insuranceChange.membershipChanged.insuranceConfirmation } : {}),
    ...(confirmation.choices.length || asked.feeSelections?.length ? { feeConfirmation: confirmation } : {}),
  } } };
}

function confirmInsurance(plan: Plan, asked: AskedTerms & InsuranceAsked, context: TermsContext & { memberId: string | null; insurance?: InsuranceCollection }, offer?: QuotedOffer): ConfirmedTerms {
  const insurance = context.insurance;
  const base = planQuote(plan, quoteHolder(context), offer);
  if (insurance?.status !== 'due') {
    if (asked.insuranceVersion !== undefined) {
      return { changed: changedMembership(plan, asked, { ...context, moved: true }, offer) };
    }
    return insurance ? { insurance } : {};
  }
  if (!insurance.required && asked.includeInsurance === undefined) return { insurance: { ...insurance, selected: false } };
  const payment = asked.payment ?? 'cash';
  const changedMinor = asked.priceChange ? minorUnits(asked.priceChange.price) : BigInt(base.totalMinor);
  const difference = changedMinor - BigInt(base.totalMinor);
  const priced: Quote = difference === 0n ? base : {
    ...base, totalMinor: changedMinor.toString(),
    lines: [...base.lines, { kind: difference > 0n ? 'supplement' : 'discount', label: difference > 0n ? 'Supplément' : 'Réduction',
      quantity: 1, unitMinor: difference.toString(), amountMinor: difference.toString() }],
    version: payloadHash({ baseVersion: base.version, changedMinor: changedMinor.toString() }),
  };
  const confirmation = insuranceConfirmation(priced, insurance, payment, { memberId: context.memberId, siteId: context.siteId, startsOn: asked.startDate, endsOn: asked.endDate });
  if (asked.insuranceVersion === confirmation?.version && asked.includeInsurance === insurance.selected) return { insurance };
  const changed = changedMembership(plan, asked, { ...context, moved: true });
  if (!changed || !confirmation) invalidRequest();
  return { changed: { membershipChanged: { ...changed.membershipChanged, quote: base, insuranceConfirmation: confirmation } } };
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
  payment: PaymentChoice, insurance = false,
): Promise<RecordedMembership> {
  if (payment === 'later' && !insurance) {
    return { id: membershipId, periodId: await firstPeriodId(tx, scope, membershipId), receipt: null };
  }
  const { periodId, receipt } = await readCashResult(tx, scope, membershipId, payment === 'later');
  if (!receipt.exempt && receipt.paymentId === null) conflict();
  return { id: membershipId, periodId, receipt };
}
