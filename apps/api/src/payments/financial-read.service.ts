import { Injectable } from '@nestjs/common';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  DatabaseService,
  type DatabaseTransaction,
} from '../database/database.service.js';
import {
  membershipPeriods,
  payments,
  periodSettlements,
  paymentReversals,
  sites,
} from '../database/schema/index.js';
import {
  customerPredicate,
  withCustomerRead,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import type { FinancialQuery, PaymentState } from './validation.js';

export function periodState() {
  return sql<PaymentState>`CASE
    WHEN ${membershipPeriods.status} = 'cancelled' THEN 'cancelled'
    WHEN ${membershipPeriods.status} = 'exempt' THEN 'exempt'
    WHEN ${periodSettlements.id} IS NOT NULL THEN 'paid'
    WHEN ${membershipPeriods.dueDate} < (now() AT TIME ZONE ${sites.timezone})::date THEN 'overdue'
    ELSE 'unpaid' END`;
}

function filters(scope: CustomerScope, query: FinancialQuery) {
  return and(
    customerPredicate(scope, membershipPeriods),
    query.siteId === undefined
      ? undefined
      : eq(membershipPeriods.siteId, query.siteId),
    query.memberId === undefined
      ? undefined
      : eq(membershipPeriods.customerId, query.memberId),
    query.membershipId === undefined
      ? undefined
      : eq(membershipPeriods.membershipId, query.membershipId),
    query.periodId === undefined
      ? undefined
      : eq(membershipPeriods.id, query.periodId),
    query.state === undefined ? undefined : eq(periodState(), query.state),
    query.dateFrom === undefined
      ? undefined
      : sql`${membershipPeriods.endsOnExclusive} > ${query.dateFrom}::date`,
    query.dateTo === undefined
      ? undefined
      : lte(membershipPeriods.startsOn, query.dateTo),
  );
}

function periodRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  query: FinancialQuery,
) {
  return tx
    .select({
      period: membershipPeriods,
      state: periodState(),
      paymentId: periodSettlements.paymentId,
      timezone: sites.timezone,
      localDate: sql<string>`(now() AT TIME ZONE ${sites.timezone})::date::text`,
    })
    .from(membershipPeriods)
    .innerJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    )
    .leftJoin(
      periodSettlements,
      and(
        eq(periodSettlements.organizationId, membershipPeriods.organizationId),
        eq(periodSettlements.membershipPeriodId, membershipPeriods.id),
      ),
    )
    .where(filters(scope, query));
}

function paymentRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  query: FinancialQuery,
) {
  return tx
    .select({
      payment: payments,
      siteId: membershipPeriods.siteId,
      memberId: membershipPeriods.customerId,
      membershipId: membershipPeriods.membershipId,
      state: periodState(),
      reversal: paymentReversals,
    })
    .from(payments)
    .innerJoin(
      membershipPeriods,
      and(
        eq(membershipPeriods.organizationId, payments.organizationId),
        eq(membershipPeriods.id, payments.membershipPeriodId),
      ),
    )
    .innerJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    )
    .leftJoin(
      periodSettlements,
      and(
        eq(periodSettlements.organizationId, membershipPeriods.organizationId),
        eq(periodSettlements.membershipPeriodId, membershipPeriods.id),
      ),
    )
    .leftJoin(
      paymentReversals,
      and(
        eq(paymentReversals.organizationId, payments.organizationId),
        eq(paymentReversals.paymentId, payments.id),
      ),
    )
    .where(filters(scope, query));
}

type PeriodRow = {
  period: typeof membershipPeriods.$inferSelect;
  state: PaymentState;
  paymentId: string | null;
  timezone: string;
  localDate: string;
};
type PaymentRow = {
  payment: typeof payments.$inferSelect;
  siteId: string;
  memberId: string;
  membershipId: string;
  state: PaymentState;
  reversal: typeof paymentReversals.$inferSelect | null;
};

function periodResource(row: PeriodRow) {
  const { customerId, priceMinor, createdAt, ...fields } = row.period;
  return {
    ...fields,
    memberId: customerId,
    priceMinor: priceMinor.toString(),
    createdAt: createdAt.toISOString(),
    state: row.state,
    paymentId: row.paymentId,
    timezone: row.timezone,
    localDate: row.localDate,
  };
}

function paymentResource(row: PaymentRow) {
  const { amountMinor, receivedAt, recordedAt, ...fields } = row.payment;
  return {
    ...fields,
    amountMinor: amountMinor.toString(),
    receivedAt: receivedAt.toISOString(),
    recordedAt: recordedAt.toISOString(),
    siteId: row.siteId,
    memberId: row.memberId,
    membershipId: row.membershipId,
    periodState: row.state,
    reversal:
      row.reversal === null
        ? null
        : {
            ...row.reversal,
            reversedAt: row.reversal.reversedAt.toISOString(),
          },
  };
}

function page<T>(rows: T[], query: FinancialQuery) {
  return {
    items: rows.slice(0, query.limit),
    limit: query.limit,
    offset: query.offset,
    hasMore: rows.length > query.limit,
  };
}

export async function readPeriod(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
) {
  const [row] = await periodRows(tx, scope, {
    limit: 1,
    offset: 0,
    periodId: id,
  }).limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return periodResource(row);
}

export async function readPayment(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
) {
  const query: FinancialQuery = { limit: 1, offset: 0 };
  const [row] = await paymentRows(tx, scope, query)
    .$dynamic()
    .where(and(filters(scope, query), eq(payments.id, id)))
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return paymentResource(row);
}

@Injectable()
export class FinancialReadService {
  constructor(private readonly database: DatabaseService) {}

  async periods(
    user: AuthenticatedUser,
    organizationId: string,
    query: FinancialQuery,
  ) {
    return this.read(user, organizationId, async (tx, scope) =>
      page(
        (
          await periodRows(tx, scope, query)
            .orderBy(
              desc(membershipPeriods.startsOn),
              desc(membershipPeriods.id),
            )
            .limit(query.limit + 1)
            .offset(query.offset)
        ).map(periodResource),
        query,
      ),
    );
  }

  async payments(
    user: AuthenticatedUser,
    organizationId: string,
    query: FinancialQuery,
  ) {
    return this.read(user, organizationId, async (tx, scope) =>
      page(
        (
          await paymentRows(tx, scope, query)
            .orderBy(desc(payments.recordedAt), desc(payments.id))
            .limit(query.limit + 1)
            .offset(query.offset)
        ).map(paymentResource),
        query,
      ),
    );
  }

  async period(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.read(user, organizationId, (tx, scope) =>
      readPeriod(tx, scope, id),
    );
  }

  async payment(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.read(user, organizationId, (tx, scope) =>
      readPayment(tx, scope, id),
    );
  }

  private async read<T>(
    user: AuthenticatedUser,
    organizationId: string,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  ): Promise<T> {
    try {
      return await withCustomerRead(
        this.database,
        user,
        { organizationHeader: organizationId, resource: 'memberships' },
        work,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
