import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { conflict } from './calendar.js';
import { paidPricesColumn, type PaidPrices } from './price-change.js';
import { paidOfferColumn, type PaidOffer } from '../offers/plan-offers.js';
import { readReceiptDetails } from './receipt-details.js';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  customers,
  memberSiteMoves,
  membershipPeriods,
  membershipPlans,
  memberships,
  payments,
  sites,
} from '../database/schema/index.js';
import { formatMemberNumber } from '../customer-domain/contracts/member-number.js';
import { publicMemberNames } from '../customer-domain/contracts/resources.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, type CustomerScope } from '../customer-domain/scope/customer-scope.js';

function receiptSiteId() {
  return sql<string>`CASE WHEN ${payments.id} IS NOT NULL THEN ${payments.collectedSiteId}
    ELSE COALESCE((
      SELECT ${memberSiteMoves.fromSiteId} FROM ${memberSiteMoves}
      WHERE ${memberSiteMoves.organizationId} = ${memberships.organizationId}
        AND ${memberSiteMoves.customerId} = ${memberships.customerId}
        AND ${memberSiteMoves.movedAt} > ${membershipPeriods.createdAt}
      ORDER BY ${memberSiteMoves.id} LIMIT 1
    ), ${memberships.siteId}) END`;
}

export type CashReceipt = {
  membershipId: string;
  paymentId: string | null;
  exempt: boolean;
  member: {
    id: string;
    fullName: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    memberNumber: string;
    memberCode: string;
  };
  site: { id: string; name: string };
  plan: { id: string; name: string; durationMonths: number };
  startDate: string;
  endDate: string;
  nextPaymentDate: string;
  amountMinor: string;
  currency: 'MAD';
  recordedAt: string;
  priceChange?: PaidPrices;
  offer?: PaidOffer;
};

export function buildImmediateCashReceipt(input: {
  member: {
    id: string;
    fullName: string;
    firstName: string | null;
    lastName: string | null;
    phone: string | null;
    memberNumber: bigint | number | string;
    memberCode: number;
  };
  site: { id: string; name: string };
  plan: { id: string; name: string; durationMonths: number };
  membership: { id: string; startDate: string; endDate: string };
  period: { status: string; createdAt: Date; offer?: PaidOffer };
  payment: { id: string; amountMinor: string | bigint; recordedAt: Date; priceChange?: PaidPrices } | null;
}): CashReceipt {
  const exempt = input.period.status === 'exempt';
  return {
    membershipId: input.membership.id,
    paymentId: exempt ? null : input.payment?.id ?? null,
    exempt,
    member: {
      id: input.member.id,
      ...publicMemberNames(input.member),
      phone: input.member.phone,
      memberNumber: formatMemberNumber(input.member.memberNumber),
      memberCode: String(input.member.memberCode),
    },
    site: { id: input.site.id, name: input.site.name },
    plan: {
      id: input.plan.id,
      name: input.plan.name,
      durationMonths: input.plan.durationMonths,
    },
    startDate: input.membership.startDate,
    endDate: input.membership.endDate,
    nextPaymentDate: input.membership.endDate,
    amountMinor: exempt || !input.payment ? '0' : String(input.payment.amountMinor),
    currency: 'MAD',
    recordedAt: (exempt || !input.payment ? input.period.createdAt : input.payment.recordedAt).toISOString(),
    ...(!exempt && input.payment?.priceChange ? { priceChange: input.payment.priceChange } : {}),
    ...(!exempt && input.payment && input.period.offer ? { offer: input.period.offer } : {}),
  };
}

export function currentPeriodFirst() {
  return [asc(membershipPeriods.startsOn), sql`${membershipPeriods.status} = 'cancelled'`, desc(membershipPeriods.createdAt)];
}

export async function readCashResult(tx: DatabaseTransaction, scope: CustomerScope,
  membershipId: string) {
  const [row] = await tx.select({
    membership: memberships,
    member: customers,
    site: { id: receiptSiteId(), name: sql<string | null>`${sites.name}` },
    plan: { id: membershipPlans.id, name: membershipPlans.name, durationMonths: membershipPlans.durationMonths },
    period: { id: membershipPeriods.id, status: membershipPeriods.status, createdAt: membershipPeriods.createdAt },
    payment: { id: payments.id, amountMinor: payments.amountMinor, recordedAt: payments.recordedAt },
    priceChange: paidPricesColumn(),
    offer: paidOfferColumn(),
  }).from(memberships)
    .innerJoin(customers, and(customerPredicate(scope, customers), eq(customers.id, memberships.customerId)))
    .innerJoin(membershipPlans, and(eq(membershipPlans.organizationId, memberships.organizationId),
      eq(membershipPlans.id, memberships.membershipPlanId)))
    .leftJoin(membershipPeriods, and(customerPredicate(scope, membershipPeriods),
      eq(membershipPeriods.membershipId, memberships.id)))
    .leftJoin(payments, and(eq(payments.organizationId, memberships.organizationId),
      eq(payments.membershipPeriodId, membershipPeriods.id)))
    .leftJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, receiptSiteId())))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)))
    .orderBy(...currentPeriodFirst(), asc(payments.recordedAt), asc(payments.id))
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  const { membership, member, site, plan, period, payment, priceChange, offer } = row;
  if (!period) conflict();
  const siteName = site.name
    ?? (payment ? (await readReceiptDetails(tx, scope.organizationId, [payment.id])).get(payment.id)?.siteName : undefined);
  if (siteName === undefined) throw new CustomerDomainError('NOT_FOUND');
  const exempt = period.status === 'exempt';
  const receipt: CashReceipt = {
    membershipId: membership.id,
    paymentId: exempt ? null : payment?.id ?? null,
    exempt,
    member: {
      id: member.id, ...publicMemberNames(member),
      phone: member.phone, memberNumber: formatMemberNumber(member.memberNumber),
      memberCode: String(member.memberCode),
    },
    site: { id: site.id, name: siteName },
    plan: { id: plan.id, name: plan.name, durationMonths: plan.durationMonths },
    startDate: membership.startDate,
    endDate: membership.endDate,
    nextPaymentDate: membership.endDate,
    amountMinor: exempt || !payment ? '0' : payment.amountMinor.toString(),
    currency: 'MAD',
    recordedAt: (exempt || !payment ? period.createdAt : payment.recordedAt).toISOString(),
    ...(priceChange ? { priceChange } : {}),
    ...(payment && offer ? { offer } : {}),
  };
  return { membership, member, periodId: period.id, receipt };
}
