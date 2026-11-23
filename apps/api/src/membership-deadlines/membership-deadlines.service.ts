import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, isNull, lt, lte, ne, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CustomerDomainError, withCustomerRead, type Pagination } from '../customer-domain/index.js';
import { DatabaseService, type DatabaseTransaction } from '../database/database.service.js';
import { customers, membershipPeriods, membershipPlans, memberships, periodSettlements, sites } from '../database/schema/index.js';
import { periodState } from '../payments/financial-read.service.js';
import type { PaymentState } from '../payments/validation.js';
import { deadlinesCsv } from './deadlines-csv.js';

export type DeadlineFilters = {
  view: 'today' | 'upcoming' | 'overdue';
  siteId?: string;
};

export type DeadlineRow = {
  membershipId: string;
  periodId: string | null;
  name: string;
  memberNumber: string;
  site: string;
  plan: string;
  date: string;
  paymentState: Exclude<PaymentState, 'cancelled'> | 'review';
};

function deadlineRows(tx: DatabaseTransaction, organizationId: string, filters: DeadlineFilters) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const overdue = filters.view === 'overdue';
  const date = overdue ? membershipPeriods.dueDate : memberships.endDate;
  const expiry = filters.view === 'today'
    ? eq(memberships.endDate, today)
    : and(gt(memberships.endDate, today), lte(memberships.endDate, sql`${today} + 7`));

  return tx.select({
    membershipId: memberships.id,
    periodId: membershipPeriods.id,
    name: sql<string>`${customers.firstName} || ' ' || ${customers.lastName}`,
    memberNumber: sql<string>`'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0')`,
    site: sites.name,
    plan: membershipPlans.name,
    date: sql<string>`${date}::text`,
    paymentState: sql<DeadlineRow['paymentState']>`CASE WHEN ${membershipPeriods.id} IS NULL THEN 'review' ELSE ${periodState()} END`,
  })
    .from(memberships)
    .innerJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId)))
    .innerJoin(customers, and(
      eq(customers.organizationId, memberships.organizationId),
      eq(customers.siteId, memberships.siteId),
      eq(customers.id, memberships.customerId),
    ))
    .innerJoin(membershipPlans, and(eq(membershipPlans.organizationId, memberships.organizationId), eq(membershipPlans.id, memberships.membershipPlanId)))
    .leftJoin(membershipPeriods, and(
      eq(membershipPeriods.organizationId, memberships.organizationId),
      eq(membershipPeriods.membershipId, memberships.id),
      overdue ? eq(membershipPeriods.status, 'expected') : and(
        ne(membershipPeriods.status, 'cancelled'),
        lte(membershipPeriods.startsOn, memberships.endDate),
        gt(membershipPeriods.endsOnExclusive, memberships.endDate),
      ),
    ))
    .leftJoin(periodSettlements, and(
      eq(periodSettlements.organizationId, membershipPeriods.organizationId),
      eq(periodSettlements.membershipPeriodId, membershipPeriods.id),
    ))
    .where(and(
      eq(memberships.organizationId, organizationId),
      filters.siteId ? eq(memberships.siteId, filters.siteId) : undefined,
      overdue
        ? and(eq(membershipPeriods.status, 'expected'), isNull(periodSettlements.id), lt(membershipPeriods.dueDate, today))
        : and(eq(memberships.status, 'active'), expiry),
    ))
    .orderBy(asc(date), asc(memberships.id), asc(membershipPeriods.id))
    .$dynamic();
}

@Injectable()
export class MembershipDeadlinesService {
  constructor(private readonly database: DatabaseService) {}

  list(user: AuthenticatedUser, organizationHeader: unknown, filters: DeadlineFilters, page: Pagination) {
    return this.read(user, organizationHeader, filters, async (rows) => {
      const items: DeadlineRow[] = await rows.limit(page.limit + 1).offset(page.offset);
      return { items: items.slice(0, page.limit), hasMore: items.length > page.limit };
    });
  }

  export(user: AuthenticatedUser, organizationHeader: unknown, filters: DeadlineFilters) {
    return this.read(user, organizationHeader, filters, async (rows) => ({
      csv: deadlinesCsv(await rows),
    }));
  }

  private read<T>(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    filters: DeadlineFilters,
    work: (rows: ReturnType<typeof deadlineRows>) => Promise<T>,
  ) {
    return withCustomerRead(this.database, user, { organizationHeader, resource: 'membership-deadlines' }, async (tx, scope) => {
      if (filters.siteId) {
        const [site] = await tx.select({ id: sites.id }).from(sites)
          .where(and(eq(sites.organizationId, scope.organizationId), eq(sites.id, filters.siteId)));
        if (!site) throw new CustomerDomainError('FORBIDDEN');
      }
      return work(deadlineRows(tx, scope.organizationId, filters));
    });
  }
}
