import { and, asc, desc, eq, sql } from 'drizzle-orm';
import { receiptSnapshotColumn, receiptSnapshotFields, type ReceiptSnapshot } from './receipt-snapshot.js';
import type { PaidFee } from '../fees/fee-collection.js';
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

export type ReceiptInsurance = {
  priceMinor: string; kind: 'once' | 'yearly' | 'calendar'; startsOn: string; endsOn: string | null; membershipPaid: boolean;
};

export type CashReceipt = {
  membershipId: string;
  paymentId: string | null;
  receiptNumber?: string;
  gymName?: string;
  collectorName?: string;
  namesCopiedOn?: string;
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
  insurance?: ReceiptInsurance;
  fees?: PaidFee[];
  membershipPaid?: boolean;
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
  payment: { id: string; amountMinor: string | bigint; recordedAt: Date; priceChange?: PaidPrices;
    insurance?: Omit<ReceiptInsurance, 'membershipPaid'>; fees?: PaidFee[]; membershipPaid?: boolean; snapshot?: ReceiptSnapshot } | null;
}): CashReceipt {
  const insurance = input.payment?.insurance && {
    priceMinor: input.payment.insurance.priceMinor, kind: input.payment.insurance.kind,
    startsOn: input.payment.insurance.startsOn, endsOn: input.payment.insurance.endsOn, membershipPaid: input.payment.membershipPaid === true,
  };
  const fees = input.payment?.fees;
  const snapshot = input.payment?.snapshot;
  const exempt = input.period.status === 'exempt' && !insurance && !fees?.length;
  return {
    membershipId: input.membership.id,
    paymentId: exempt ? null : input.payment?.id ?? null,
    exempt,
    ...receiptSnapshotFields(snapshot),
    member: {
      id: input.member.id,
      ...publicMemberNames(input.member),
      ...(snapshot ? { fullName: snapshot.memberName, firstName: snapshot.memberFirstName ?? '', lastName: snapshot.memberLastName ?? '' } : {}),
      phone: input.member.phone,
      memberNumber: formatMemberNumber(input.member.memberNumber),
      memberCode: snapshot?.memberCode ?? String(input.member.memberCode),
    },
    site: { id: input.site.id, name: snapshot?.siteName ?? input.site.name },
    plan: {
      id: input.plan.id,
      name: snapshot?.planName ?? input.plan.name,
      durationMonths: input.plan.durationMonths,
    },
    startDate: snapshot?.periodStart ?? input.membership.startDate,
    endDate: snapshot?.periodEnd ?? input.membership.endDate,
    nextPaymentDate: snapshot?.periodEnd ?? input.membership.endDate,
    amountMinor: exempt || !input.payment ? '0' : String(input.payment.amountMinor),
    currency: 'MAD',
    recordedAt: (exempt || !input.payment ? input.period.createdAt : input.payment.recordedAt).toISOString(),
    ...(!exempt && input.payment?.priceChange ? { priceChange: input.payment.priceChange } : {}),
    ...(!exempt && input.payment && input.period.offer && (!insurance && !fees?.length || input.payment.membershipPaid === true) ? { offer: input.period.offer } : {}),
    ...(insurance ? { insurance } : {}),
    ...(fees?.length ? { fees, membershipPaid: input.payment?.membershipPaid === true } : {}),
  };
}

export function currentPeriodFirst() {
  return [asc(membershipPeriods.startsOn), sql`${membershipPeriods.status} = 'cancelled'`, desc(membershipPeriods.createdAt)];
}

export async function readCashResult(tx: DatabaseTransaction, scope: CustomerScope,
  membershipId: string, insuranceOnly = false) {
  const periodPayments = insuranceOnly ? sql`` : sql`
      SELECT paid.id AS payment_id, 0 AS rank, paid.recorded_at FROM app.payments AS paid
      WHERE paid.organization_id = ${memberships.organizationId} AND paid.membership_period_id = ${membershipPeriods.id}
      UNION ALL`;
  const cashSource = sql`LATERAL (
    SELECT candidate.payment_id FROM (${periodPayments}
      SELECT insurance.payment_id, 1 AS rank, NULL::timestamptz AS recorded_at FROM app.member_insurance_periods AS insurance
      WHERE insurance.organization_id = ${memberships.organizationId} AND insurance.source_period_id = ${membershipPeriods.id}
      UNION ALL
      SELECT fee.payment_id, 1 AS rank, NULL::timestamptz AS recorded_at FROM app.member_fee_payments AS fee
      WHERE fee.organization_id = ${memberships.organizationId} AND fee.source_period_id = ${membershipPeriods.id}
    ) AS candidate
    ORDER BY candidate.rank, candidate.recorded_at, candidate.payment_id LIMIT 1
  ) AS cash_source`;
  const [row] = await tx.select({
    membership: memberships,
    member: customers,
    site: { id: receiptSiteId(), name: sql<string | null>`${sites.name}` },
    plan: { id: membershipPlans.id, name: membershipPlans.name, durationMonths: membershipPlans.durationMonths },
    period: { id: membershipPeriods.id, status: membershipPeriods.status, createdAt: membershipPeriods.createdAt },
    payment: { id: payments.id, amountMinor: payments.amountMinor, recordedAt: payments.recordedAt },
    snapshot: receiptSnapshotColumn(memberships.organizationId,payments.id),
    priceChange: paidPricesColumn(),
    offer: paidOfferColumn(),
    fees: sql<PaidFee[] | null>`(SELECT jsonb_agg(jsonb_build_object('id',fee.fee_id,'name',fee.name,'quantity',fee.quantity,'unitMinor',fee.unit_minor::text,'amountMinor',fee.amount_minor::text) ORDER BY fee.payment_position) FROM app.member_fee_payments fee WHERE fee.organization_id = ${memberships.organizationId} AND fee.payment_id = ${payments.id})`,
    membershipPaid: sql<boolean>`${payments.membershipPeriodId} IS NOT NULL`,
    insurance: sql<ReceiptInsurance | null>`(SELECT jsonb_build_object(
      'priceMinor', insurance.price_minor::text, 'kind', insurance.kind, 'startsOn', insurance.starts_on::text,
      'endsOn', insurance.ends_on::text, 'membershipPaid', ${payments.membershipPeriodId} IS NOT NULL)
      FROM app.member_insurance_periods insurance WHERE insurance.organization_id = ${memberships.organizationId}
        AND insurance.payment_id = ${payments.id})`,
  }).from(memberships)
    .innerJoin(customers, and(customerPredicate(scope, customers), eq(customers.id, memberships.customerId)))
    .innerJoin(membershipPlans, and(eq(membershipPlans.organizationId, memberships.organizationId),
      eq(membershipPlans.id, memberships.membershipPlanId)))
    .leftJoin(membershipPeriods, and(customerPredicate(scope, membershipPeriods),
      eq(membershipPeriods.membershipId, memberships.id)))
    .leftJoin(cashSource, sql`true`)
    .leftJoin(payments, and(eq(payments.organizationId, memberships.organizationId), sql`${payments.id} = cash_source.payment_id`))
    .leftJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, receiptSiteId())))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)))
    .orderBy(...currentPeriodFirst())
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  const { membership, member, site, plan, period, payment, priceChange, offer, insurance, fees, membershipPaid, snapshot } = row;
  if (!period) conflict();
  const siteName = snapshot?.siteName ?? site.name
    ?? (payment ? (await readReceiptDetails(tx, scope.organizationId, [payment.id])).get(payment.id)?.siteName : undefined);
  if (siteName === undefined) throw new CustomerDomainError('NOT_FOUND');
  const exempt = period.status === 'exempt' && !insurance && !fees?.length;
  const receipt: CashReceipt = {
    membershipId: membership.id,
    paymentId: exempt ? null : payment?.id ?? null,
    exempt,
    ...receiptSnapshotFields(snapshot),
    member: {
      id: member.id, ...publicMemberNames(member),
      ...(snapshot ? { fullName: snapshot.memberName, firstName: snapshot.memberFirstName ?? '', lastName: snapshot.memberLastName ?? '' } : {}),
      phone: member.phone, memberNumber: formatMemberNumber(member.memberNumber),
      memberCode: snapshot?.memberCode ?? String(member.memberCode),
    },
    site: { id: site.id, name: siteName },
    plan: { id: plan.id, name: snapshot?.planName ?? plan.name, durationMonths: plan.durationMonths },
    startDate: snapshot?.periodStart ?? membership.startDate,
    endDate: snapshot?.periodEnd ?? membership.endDate,
    nextPaymentDate: snapshot?.periodEnd ?? membership.endDate,
    amountMinor: exempt || !payment ? '0' : payment.amountMinor.toString(),
    currency: 'MAD',
    recordedAt: (exempt || !payment ? period.createdAt : payment.recordedAt).toISOString(),
    ...(priceChange ? { priceChange } : {}),
    ...(payment && offer && (!insurance && !fees?.length || membershipPaid) ? { offer } : {}),
    ...(insurance ? { insurance } : {}),
    ...(fees?.length ? { fees, membershipPaid } : {}),
  };
  return { membership, member, periodId: period.id, receipt };
}
