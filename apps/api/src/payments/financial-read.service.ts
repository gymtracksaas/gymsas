import { Injectable } from '@nestjs/common';
import { and, desc, eq, lte, sql } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import type { PermissionKey } from '../authorization/permission-catalog.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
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

/**
 * The catalogue binding of one financial read (GYM-93).
 *
 * `permission` is the exact action the route exists for. `alsoRequire` is the
 * same-resource co-grant: an action this read needs on its own resource in
 * order to be able to answer at all.
 *
 * The bindings are source-backed:
 *
 * - The two period reads report on `app.membership_periods` only, so they need
 *   `periods.read` and nothing else.
 * - The two payment reads inner-join `app.membership_periods`, whose SELECT
 *   policy is separately enforced on `periods.read`. Without that co-grant the
 *   payment list would silently become an empty success. The state a payment
 *   read reports is derived from `app.period_settlements`, whose visibility
 *   follows `periods.read` as well, so a role that cannot see the periods
 *   must not be told a period is unpaid or that a reversal is absent.
 *
 * A missing grant is a FORBIDDEN denial. It must never degrade into an empty
 * list, a false `unpaid` state, a false absent reversal or a false
 * NOT_FOUND.
 *
 * `payments.read` is therefore the primary action of a payment read and
 * `periods.read` is only its co-grant; the period reads keep `periods.read`
 * as their primary action. Neither read declares `periods.read` as a
 * substitute primary action for the other.
 */
type FinancialReadBinding = {
  permission: PermissionKey;
  alsoRequire?: PermissionKey;
};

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

/**
 * Financial reads for legacy Owner/Manager staff and, since GYM-93, for custom
 * roles holding the exact action permission of the route.
 *
 * Every read declares its own action, so a role that holds `periods.read` but
 * not `payments.read` cannot read receipts, and a role that holds only
 * `payments.read` cannot read receipts either: the receipt query joins the
 * membership periods it reports on, and that join is separately enforced on
 * `periods.read`.
 *
 * The rollout state is injected; its default (used by direct construction) is
 * the disabled state, so custom roles are denied unless a deployment has
 * explicitly activated the exact action.
 */
@Injectable()
export class FinancialReadService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
  ) {}

  async periods(
    user: AuthenticatedUser,
    organizationId: string,
    query: FinancialQuery,
  ) {
    return this.read(
      user,
      organizationId,
      { permission: 'periods.read' },
      async (tx, scope) =>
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
    return this.read(
      user,
      organizationId,
      { permission: 'payments.read', alsoRequire: 'periods.read' },
      async (tx, scope) =>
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
    return this.read(
      user,
      organizationId,
      { permission: 'periods.read' },
      (tx, scope) => readPeriod(tx, scope, id),
    );
  }

  async payment(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.read(
      user,
      organizationId,
      { permission: 'payments.read', alsoRequire: 'periods.read' },
      (tx, scope) => readPayment(tx, scope, id),
    );
  }

  private async read<T>(
    user: AuthenticatedUser,
    organizationId: string,
    binding: FinancialReadBinding,
    work: (tx: DatabaseTransaction, scope: CustomerScope) => Promise<T>,
  ): Promise<T> {
    try {
      return await withCustomerRead(
        this.database,
        user,
        {
          organizationHeader: organizationId,
          // Financial routes share the `memberships` customer resource, which
          // owns `periods.*` and `payments.read` in the catalogue.
          resource: 'memberships',
          permission: binding.permission,
          ...(binding.alsoRequire === undefined
            ? {}
            : { alsoRequire: binding.alsoRequire }),
          rbacRollout: this.rbacRollout,
          // No site is declared: the financial reads are filtered through the
          // query predicate, and a legacy Manager assigned to no site keeps
          // receiving an empty list instead of a FORBIDDEN denial.
        },
        work,
      );
    } catch (error) {
      throw translateCustomerDatabaseError(error);
    }
  }
}
