import { and, asc, eq, sql } from 'drizzle-orm';
import { conflict } from './calendar.js';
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

export async function readCashResult(tx: DatabaseTransaction, scope: CustomerScope,
  membershipId: string) {
  const [row] = await tx.select({
    membership: memberships,
    member: customers,
    memberNumber,
    site: { id: sites.id, name: sites.name },
    plan: { id: membershipPlans.id, name: membershipPlans.name, durationMonths: membershipPlans.durationMonths },
    period: { id: membershipPeriods.id, status: membershipPeriods.status, createdAt: membershipPeriods.createdAt },
    payment: { id: payments.id, amountMinor: payments.amountMinor, recordedAt: payments.recordedAt },
  }).from(memberships)
    .innerJoin(customers, and(customerPredicate(scope, customers), eq(customers.id, memberships.customerId)))
    .innerJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId)))
    .innerJoin(membershipPlans, and(eq(membershipPlans.organizationId, memberships.organizationId),
      eq(membershipPlans.id, memberships.membershipPlanId)))
    .leftJoin(membershipPeriods, and(customerPredicate(scope, membershipPeriods),
      eq(membershipPeriods.membershipId, memberships.id)))
    .leftJoin(payments, and(eq(payments.organizationId, memberships.organizationId),
      eq(payments.membershipPeriodId, membershipPeriods.id)))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, membershipId)))
    .orderBy(asc(membershipPeriods.startsOn), asc(payments.recordedAt), asc(payments.id))
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  const { membership, member, site, plan, period, payment } = row;
  if (!period) conflict();
  const exempt = period.status === 'exempt';
  const receipt: CashReceipt = {
    paymentId: exempt ? null : payment?.id ?? null,
    exempt,
    member: {
      id: member.id, firstName: member.firstName, lastName: member.lastName,
      phone: member.phone, memberNumber: row.memberNumber,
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
  return { membership, member, periodId: period.id, receipt };
}
