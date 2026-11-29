import { and, asc, eq, sql } from 'drizzle-orm';
import type { DatabaseTransaction } from '../database/database.service.js';
import {
  customers,
  membershipPeriods,
  membershipPlans,
  memberships,
  payments,
  sites,
} from '../database/schema/index.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { customerPredicate, type CustomerScope } from '../customer-domain/scope/customer-scope.js';

export type CashReceipt = {
  paymentId: string | null;
  exempt: boolean;
  member: {
    id: string;
    firstName: string;
    lastName: string;
    phone: string | null;
    memberNumber: string;
  };
  site: { id: string; name: string };
  plan: { id: string; name: string; durationMonths: number };
  startDate: string;
  endDate: string;
  nextPaymentDate: string;
  amountMinor: string;
  currency: 'MAD';
  recordedAt: string;
};

const memberNumber = sql<string>`'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0')`;

export async function readCashReceipt(tx: DatabaseTransaction, scope: CustomerScope,
  membershipId: string): Promise<CashReceipt> {
  const [membership] = await tx.select().from(memberships)
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)));
  if (!membership) throw new CustomerDomainError('NOT_FOUND');
  const [member] = await tx.select({
    id: customers.id,
    firstName: customers.firstName,
    lastName: customers.lastName,
    phone: customers.phone,
    memberNumber,
  }).from(customers)
    .where(and(customerPredicate(scope, customers), eq(customers.id, membership.customerId)));
  if (!member) throw new CustomerDomainError('NOT_FOUND');
  const [site] = await tx.select({ id: sites.id, name: sites.name }).from(sites)
    .where(and(eq(sites.organizationId, membership.organizationId), eq(sites.id, membership.siteId)));
  const [plan] = await tx.select({
    id: membershipPlans.id,
    name: membershipPlans.name,
    durationMonths: membershipPlans.durationMonths,
  }).from(membershipPlans)
    .where(and(eq(membershipPlans.organizationId, membership.organizationId), eq(membershipPlans.id, membership.membershipPlanId)));
  const [period] = await tx.select({
    id: membershipPeriods.id,
    priceMinor: membershipPeriods.priceMinor,
    status: membershipPeriods.status,
    createdAt: membershipPeriods.createdAt,
  })
    .from(membershipPeriods)
    .where(and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.membershipId, membershipId)))
    .orderBy(asc(membershipPeriods.startsOn))
    .limit(1);
  if (!site || !plan || !period) throw new CustomerDomainError('NOT_FOUND');
  const [payment] = await tx.select({
    id: payments.id,
    amountMinor: payments.amountMinor,
    recordedAt: payments.recordedAt,
  }).from(payments)
    .where(and(
      eq(payments.organizationId, membership.organizationId),
      eq(payments.membershipPeriodId, period.id),
    ))
    .orderBy(asc(payments.recordedAt), asc(payments.id))
    .limit(1);
  const exempt = period.status === 'exempt';
  return {
    paymentId: exempt ? null : payment?.id ?? null,
    exempt,
    member: {
      id: member.id,
      firstName: member.firstName,
      lastName: member.lastName,
      phone: member.phone,
      memberNumber: member.memberNumber,
    },
    site: { id: site.id, name: site.name },
    plan: { id: plan.id, name: plan.name, durationMonths: plan.durationMonths },
    startDate: membership.startDate,
    endDate: membership.endDate,
    nextPaymentDate: membership.endDate,
    amountMinor: exempt || !payment ? '0' : payment.amountMinor.toString(),
    currency: 'MAD',
    recordedAt: (exempt || !payment ? period.createdAt : payment.recordedAt).toISOString(),
  };
}
