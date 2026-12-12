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
  const [row] = await tx.select({
    membership: { startDate: memberships.startDate, endDate: memberships.endDate },
    member: {
      id: customers.id, firstName: customers.firstName, lastName: customers.lastName,
      phone: customers.phone, memberNumber,
    },
    site: { id: sites.id, name: sites.name },
    plan: { id: membershipPlans.id, name: membershipPlans.name, durationMonths: membershipPlans.durationMonths },
    period: { status: membershipPeriods.status, createdAt: membershipPeriods.createdAt },
    payment: { id: payments.id, amountMinor: payments.amountMinor, recordedAt: payments.recordedAt },
  }).from(memberships)
    .innerJoin(customers, and(customerPredicate(scope, customers), eq(customers.id, memberships.customerId)))
    .innerJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId)))
    .innerJoin(membershipPlans, and(eq(membershipPlans.organizationId, memberships.organizationId),
      eq(membershipPlans.id, memberships.membershipPlanId)))
    .innerJoin(membershipPeriods, and(customerPredicate(scope, membershipPeriods),
      eq(membershipPeriods.membershipId, memberships.id)))
    .leftJoin(payments, and(eq(payments.organizationId, memberships.organizationId),
      eq(payments.membershipPeriodId, membershipPeriods.id)))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)))
    .orderBy(asc(membershipPeriods.startsOn), asc(payments.recordedAt), asc(payments.id))
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  const { membership, member, site, plan, period, payment } = row;
  const exempt = period.status === 'exempt';
  return {
    paymentId: exempt ? null : payment?.id ?? null,
    exempt,
    member: {
      id: member.id, firstName: member.firstName, lastName: member.lastName,
      phone: member.phone, memberNumber: member.memberNumber,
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
