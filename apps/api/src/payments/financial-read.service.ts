import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, inArray, lte, sql, type SQL } from 'drizzle-orm';
import { alias, type AnyPgColumn } from 'drizzle-orm/pg-core';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import {
  CredentialGateReadException,
  CredentialGateService,
} from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import {
  DatabaseService,
  type DatabaseTransaction,
  type IdentityReadBudget,
} from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import {
  membershipPeriods,
  payments,
  periodSettlements,
  paymentReversals,
  sites,
  staffMemberships,
} from '../database/schema/index.js';
import {
  assertCustomerPermission,
  isCustomerPermissionEffective,
  customerPredicate,
  resolveScope,
  resolveScopeWithWorkspace,
  type CustomerScope,
} from '../customer-domain/scope/customer-scope.js';
import { organizationHeader, uuid } from '../customer-domain/validation/scalars.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
import { isRecoverableReceiptTimeout, translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import type { SelectedWorkspace } from '../me/selected-workspace.js';
import { bindStaffAdminScope } from '../staff/staff-scope.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';
import type { FinancialQuery, PaymentQuery, PaymentState } from './validation.js';

export function periodState() {
  return sql<PaymentState>`CASE
    WHEN ${membershipPeriods.status} = 'cancelled' THEN 'cancelled'
    WHEN ${membershipPeriods.status} = 'exempt' THEN 'exempt'
    WHEN ${periodSettlements.id} IS NOT NULL THEN 'paid'
    WHEN ${membershipPeriods.dueDate} < (now() AT TIME ZONE ${sites.timezone})::date THEN 'overdue'
    ELSE 'unpaid' END`;
}

const collectionSites = alias(sites, 'collection_site');

function stateFilter(state: PaymentState) {
  switch (state) {
    case 'cancelled':
      return eq(membershipPeriods.status, 'cancelled');
    case 'exempt':
      return eq(membershipPeriods.status, 'exempt');
    case 'paid':
      return and(
        eq(membershipPeriods.status, 'expected'),
        sql`EXISTS (SELECT 1 FROM app.period_settlements ps WHERE ps.organization_id = ${membershipPeriods.organizationId} AND ps.membership_period_id = ${membershipPeriods.id})`,
      );
    case 'overdue':
      return and(
        eq(membershipPeriods.status, 'expected'),
        sql`NOT EXISTS (SELECT 1 FROM app.period_settlements ps WHERE ps.organization_id = ${membershipPeriods.organizationId} AND ps.membership_period_id = ${membershipPeriods.id})`,
        sql`${membershipPeriods.dueDate} < (now() AT TIME ZONE ${sites.timezone})::date`,
      );
    case 'unpaid':
      return and(
        eq(membershipPeriods.status, 'expected'),
        sql`NOT EXISTS (SELECT 1 FROM app.period_settlements ps WHERE ps.organization_id = ${membershipPeriods.organizationId} AND ps.membership_period_id = ${membershipPeriods.id})`,
        sql`${membershipPeriods.dueDate} >= (now() AT TIME ZONE ${sites.timezone})::date`,
      );
  }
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
    query.state === undefined ? undefined : stateFilter(query.state),
    query.dateFrom === undefined
      ? undefined
      : sql`${membershipPeriods.endsOnExclusive} > ${query.dateFrom}::date`,
    query.dateTo === undefined
      ? undefined
      : lte(membershipPeriods.startsOn, query.dateTo),
  );
}

function receivedDateFilters(query: PaymentQuery) {
  return and(
    query.receivedFrom === undefined
      ? undefined
      : and(
          sql`${payments.receivedAt} >= (${query.receivedFrom}::date::timestamp AT TIME ZONE 'UTC') - interval '1 day'`,
          sql`(${payments.receivedAt} AT TIME ZONE ${collectionSites.timezone})::date >= ${query.receivedFrom}::date`,
        ),
    query.receivedTo === undefined
      ? undefined
      : and(
          sql`${payments.receivedAt} < ((${query.receivedTo}::date + 1)::timestamp AT TIME ZONE 'UTC') + interval '1 day'`,
          sql`(${payments.receivedAt} AT TIME ZONE ${collectionSites.timezone})::date <= ${query.receivedTo}::date`,
        ),
  );
}

function paymentFilters(scope: CustomerScope, query: PaymentQuery) {
  return and(
    filters(scope, query),
    query.recordedByAuthUserId === undefined
      ? undefined
      : eq(payments.recordedByAuthUserId, query.recordedByAuthUserId),
    receivedDateFilters(query),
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

async function firstLedgerPage(tx: DatabaseTransaction, organizationId: string, limit: number): Promise<PaymentRow[]> {
  const rows = await tx.select({
    payment: {
      id: sql<string>`id`,
      organizationId: sql<string>`organization_id`,
      membershipPeriodId: sql<string>`membership_period_id`,
      amountMinor: sql`amount_minor`.mapWith(payments.amountMinor),
      currency: sql<string>`currency`,
      method: sql<'cash'>`method`,
      receivedAt: sql`received_at`.mapWith(payments.receivedAt),
      recordedAt: sql`recorded_at`.mapWith(payments.recordedAt),
      recordedByAuthUserId: sql<string>`recorded_by_auth_user_id`,
      collectedSiteId: sql<string>`collected_site_id`,
      backdateReason: sql<string | null>`backdate_reason`,
    },
    siteId: sql<string>`site_id`,
    memberId: sql<string>`member_id`,
    membershipId: sql<string>`membership_id`,
    state: sql<PaymentState>`period_state`,
    reversal: {
      id: sql<string>`reversal_id`,
      organizationId: sql<string>`organization_id`,
      paymentId: sql<string>`id`,
      reversedByAuthUserId: sql<string>`reversed_by_auth_user_id`,
      reason: sql<string>`reason`,
      reversedAt: sql`reversed_at`.mapWith(paymentReversals.reversedAt),
    },
    recordedByEmail: sql<string | null>`contact_email`,
    recordedByName: sql<string | null>`display_name`,
    recordedByRole: sql<'owner' | 'manager' | null>`collector_role`,
    recordedByMembershipId: sql<string | null>`collector_id`,
  }).from(sql`private.payment_ledger_first_page(${organizationId}::uuid, ${limit}::integer)`)
    .orderBy(sql`recorded_at DESC, id DESC`);
  return rows.map(row => ({ ...row, reversal: row.reversal?.id ? row.reversal : null }));
}

function ledgerPage(tx: DatabaseTransaction, scope: CustomerScope, query: PaymentQuery) {
  const needsPeriodJoin =
    scope.role !== 'owner' ||
    query.siteId !== undefined ||
    query.memberId !== undefined ||
    query.membershipId !== undefined ||
    query.dateFrom !== undefined ||
    query.dateTo !== undefined ||
    query.state !== undefined;
  const needsPeriodSiteJoin = query.state === 'overdue' || query.state === 'unpaid';
  const needsCollectionSiteJoin =
    scope.role !== 'owner' ||
    query.receivedFrom !== undefined ||
    query.receivedTo !== undefined;

  if (query.view === 'ledger' && !needsPeriodJoin && !needsCollectionSiteJoin &&
      !query.periodId && !query.recordedByAuthUserId && !query.reversal &&
      !query.afterId && !query.beforeId && query.offset === 0) {
    return firstLedgerPage(tx, scope.organizationId, query.limit + 1);
  }

  const base = tx
    .select({ payment: getTableColumns(payments) })
    .from(payments)
    .$dynamic();

  if (needsPeriodJoin) {
    base.innerJoin(
      membershipPeriods,
      and(
        eq(membershipPeriods.organizationId, payments.organizationId),
        eq(membershipPeriods.id, payments.membershipPeriodId),
      ),
    );
  }
  if (needsPeriodSiteJoin) {
    base.innerJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    );
  }
  if (needsCollectionSiteJoin) {
    base.innerJoin(
      collectionSites,
      and(
        eq(collectionSites.organizationId, payments.organizationId),
        eq(collectionSites.id, payments.collectedSiteId),
      ),
    );
  }

  const pageFilters = needsPeriodJoin
    ? paymentFilters(scope, query)
    : and(
        eq(payments.organizationId, scope.organizationId),
        query.periodId === undefined
          ? undefined
          : eq(payments.membershipPeriodId, query.periodId),
        query.recordedByAuthUserId === undefined
          ? undefined
          : eq(payments.recordedByAuthUserId, query.recordedByAuthUserId),
        receivedDateFilters(query),
      );

  const cursor = query.afterId ?? query.beforeId;
  const anchor = alias(payments, 'ledger_anchor');
  const direction = query.beforeId ? asc : desc;
  const comparison = query.beforeId ? sql`>` : sql`<`;
  const reversed = sql`exists (
    select 1 from ${paymentReversals}
    where ${paymentReversals.organizationId} = ${payments.organizationId}
      and ${paymentReversals.paymentId} = ${payments.id}
  )`;
  const rows = base
    .where(and(
      pageFilters,
      query.reversal === undefined ? undefined : query.reversal === 'reversed' ? reversed : sql`not ${reversed}`,
      cursor === undefined ? undefined : sql`(${payments.recordedAt}, ${payments.id}) ${comparison} (
        select ${anchor.recordedAt}, ${anchor.id} from ${payments} as ledger_anchor
        where ${anchor.organizationId} = ${scope.organizationId} and ${anchor.id} = ${cursor}
      )`,
    ))
    .orderBy(direction(payments.recordedAt), direction(payments.id))
    .limit(query.limit + 1)
    .offset(query.offset)
    .as('ledger_page');
  const collector = paymentCollector(tx, rows.payment);
  return tx
    .select({
      payment: { ...rows.payment },
      siteId: membershipPeriods.siteId,
      memberId: membershipPeriods.customerId,
      membershipId: membershipPeriods.membershipId,
      state: periodState(),
      reversal: paymentReversals,
      recordedByEmail: collector.contactEmail,
      recordedByName: collector.displayName,
      recordedByRole: collector.role,
      recordedByMembershipId: collector.id,
    })
    .from(rows)
    .innerJoin(
      membershipPeriods,
      and(
        eq(membershipPeriods.organizationId, rows.payment.organizationId),
        eq(membershipPeriods.id, rows.payment.membershipPeriodId),
      ),
    )
    .innerJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    )
    .innerJoin(
      collectionSites,
      and(
        eq(collectionSites.organizationId, rows.payment.organizationId),
        eq(collectionSites.id, rows.payment.collectedSiteId),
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
        eq(paymentReversals.organizationId, rows.payment.organizationId),
        eq(paymentReversals.paymentId, rows.payment.id),
      ),
    )
    .leftJoinLateral(collector, sql`true`)
    .orderBy(direction(rows.payment.recordedAt), direction(rows.payment.id));
}

function paymentCollector(tx: DatabaseTransaction, source: { organizationId: AnyPgColumn; recordedByAuthUserId: AnyPgColumn }) {
  return tx
    .select({
      id: staffMemberships.id,
      displayName: staffMemberships.displayName,
      contactEmail: staffMemberships.contactEmail,
      role: staffMemberships.role,
    })
    .from(staffMemberships)
    .where(and(
      eq(staffMemberships.organizationId, source.organizationId),
      eq(staffMemberships.authUserId, source.recordedByAuthUserId),
    ))
    .orderBy(...paymentCollectorOrder())
    .limit(1)
    .as('payment_collector');
}

function paymentCollectorOrder() {
  return [sql`(${staffMemberships.revokedAt} IS NULL) DESC`, desc(staffMemberships.createdAt), desc(staffMemberships.id)];
}

type LedgerCollector = { authUserId: string; displayName: string | null; role: 'owner' | 'manager' | null };

function ledgerCollector(authUserId: string, collector: { displayName: string | null; role: 'owner' | 'manager' | null }): LedgerCollector {
  return { authUserId, displayName: collector.displayName, role: collector.role };
}

async function selectedLedgerCollector(tx: DatabaseTransaction, scope: CustomerScope, authUserId: string): Promise<LedgerCollector | null> {
  const [collector] = await tx
    .select({ displayName: staffMemberships.displayName, role: staffMemberships.role })
    .from(staffMemberships)
    .where(and(
      eq(staffMemberships.organizationId, scope.organizationId),
      eq(staffMemberships.authUserId, authUserId),
    ))
    .orderBy(...paymentCollectorOrder())
    .limit(1);
  return collector ? ledgerCollector(authUserId, { displayName: collector.displayName ?? null, role: collector.role ?? null }) : null;
}

function paymentRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  query: PaymentQuery,
) {
  const collector = paymentCollector(tx, payments);
  return tx
    .select({
      payment: payments,
      siteId: membershipPeriods.siteId,
      memberId: membershipPeriods.customerId,
      membershipId: membershipPeriods.membershipId,
      state: periodState(),
      reversal: paymentReversals,
      recordedByEmail: collector.contactEmail,
      recordedByName: collector.displayName,
      recordedByRole: collector.role,
      recordedByMembershipId: collector.id,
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
    .innerJoin(
      collectionSites,
      and(
        eq(collectionSites.organizationId, payments.organizationId),
        eq(collectionSites.id, payments.collectedSiteId),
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
    .leftJoinLateral(collector, sql`true`)
    .where(paymentFilters(scope, query));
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
  recordedByEmail: string | null;
  recordedByName: string | null;
  recordedByRole: 'owner' | 'manager' | null;
  recordedByMembershipId: string | null;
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
    recordedBy: {
      id: row.payment.recordedByAuthUserId,
      email: row.recordedByEmail ?? null,
      displayName: row.recordedByName ?? null,
      role: row.recordedByRole ?? null,
      identified: row.recordedByMembershipId != null,
    },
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
  const query: PaymentQuery = { limit: 1, offset: 0 };
  const [row] = await paymentRows(tx, scope, query)
    .$dynamic()
    .where(and(paymentFilters(scope, query), eq(payments.id, id)))
    .limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return paymentResource(row);
}

export const cashSummaryPermission = {
  resource: 'payments-summary',
  permission: 'payments.summary.read',
} as const;

type SummaryGrain = {
  siteId: string;
  siteName: string;
  authUserId: string;
  email: string | null;
  todayCount: string;
  todayNet: string;
  todayReversedCount: string;
  todayReversedAmount: string;
  weekCount: string;
  weekNet: string;
  weekReversedCount: string;
  weekReversedAmount: string;
  monthCount: string;
  monthNet: string;
  monthReversedCount: string;
  monthReversedAmount: string;
};

type SummaryBucket = {
  count: number;
  netAmountMinor: string;
  reversedCount: number;
  reversedAmountMinor: string;
};

type MutableBucket = {
  count: number;
  net: bigint;
  reversedCount: number;
  reversedAmount: bigint;
};

function emptyBucket(): MutableBucket {
  return { count: 0, net: 0n, reversedCount: 0, reversedAmount: 0n };
}

function addTo(bucket: MutableBucket, grain: SummaryGrain, period: 'today' | 'week' | 'month') {
  bucket.count += Number(grain[`${period}Count`]);
  bucket.net += BigInt(grain[`${period}Net`]);
  bucket.reversedCount += Number(grain[`${period}ReversedCount`]);
  bucket.reversedAmount += BigInt(grain[`${period}ReversedAmount`]);
}

function serializeBucket(bucket: MutableBucket): SummaryBucket {
  return {
    count: bucket.count,
    netAmountMinor: bucket.net.toString(),
    reversedCount: bucket.reversedCount,
    reversedAmountMinor: bucket.reversedAmount.toString(),
  };
}

type MutableSummary = { today: MutableBucket; week: MutableBucket; month: MutableBucket };

function emptySummary(): MutableSummary {
  return { today: emptyBucket(), week: emptyBucket(), month: emptyBucket() };
}

function serializeSummary(summary: MutableSummary) {
  return {
    today: serializeBucket(summary.today),
    week: serializeBucket(summary.week),
    month: serializeBucket(summary.month),
  };
}

function summarize(rows: SummaryGrain[]) {
  const organization = emptySummary();
  const siteEntries = new Map<string, { siteId: string; siteName: string; summary: MutableSummary }>();
  const assistantEntries = new Map<
    string,
    { authUserId: string; email: string | null; summary: MutableSummary }
  >();
  for (const grain of rows) {
    const targets: MutableSummary[] = [organization];
    let site = siteEntries.get(grain.siteId);
    if (site === undefined) {
      site = { siteId: grain.siteId, siteName: grain.siteName, summary: emptySummary() };
      siteEntries.set(grain.siteId, site);
    }
    targets.push(site.summary);
    let assistant = assistantEntries.get(grain.authUserId);
    if (assistant === undefined) {
      assistant = { authUserId: grain.authUserId, email: grain.email, summary: emptySummary() };
      assistantEntries.set(grain.authUserId, assistant);
    }
    targets.push(assistant.summary);
    for (const target of targets) {
      addTo(target.today, grain, 'today');
      addTo(target.week, grain, 'week');
      addTo(target.month, grain, 'month');
    }
  }
  return {
    currency: 'MAD' as const,
    ...serializeSummary(organization),
    sites: [...siteEntries.values()]
      .sort(
        (left, right) =>
          compareStrings(left.siteName, right.siteName) ||
          compareStrings(left.siteId, right.siteId),
      )
      .map((entry) => ({
        siteId: entry.siteId,
        siteName: entry.siteName,
        ...serializeSummary(entry.summary),
      })),
    assistants: [...assistantEntries.values()]
      .sort(
        (left, right) =>
          compareStrings(left.email ?? '~', right.email ?? '~') ||
          compareStrings(left.authUserId, right.authUserId),
      )
      .map((entry) => ({
        authUserId: entry.authUserId,
        email: entry.email,
        ...serializeSummary(entry.summary),
      })),
  };
}

function compareStrings(left: string, right: string): number {
  return left < right ? -1 : left > right ? 1 : 0;
}

function visiblePayments(scope: CustomerScope) {
  const siteFilter =
    scope.role === 'owner'
      ? undefined
      : scope.siteIds.length === 0
        ? sql`false`
        : inArray(payments.collectedSiteId, [...scope.siteIds]);
  return and(eq(payments.organizationId, scope.organizationId), siteFilter);
}

function visibleSites(scope: CustomerScope) {
  const siteFilter =
    scope.role === 'owner'
      ? undefined
      : scope.siteIds.length === 0
        ? sql`false`
        : inArray(sites.id, [...scope.siteIds]);
  return and(eq(sites.organizationId, scope.organizationId), siteFilter);
}

function periodTotals(period: 'day' | 'week' | 'month', column: 'today' | 'week' | 'month') {
  const since = sql`events.event_day >= date_trunc(${sql.raw(`'${period}'`)}, events.local_now)`;
  return sql`
    count(*) FILTER (WHERE NOT events.reversed AND ${since}) AS ${sql.identifier(`${column}Count`)},
    COALESCE(sum(events.amount) FILTER (WHERE NOT events.reversed AND ${since}), 0) AS ${sql.identifier(`${column}Net`)},
    count(*) FILTER (WHERE events.reversed AND ${since}) AS ${sql.identifier(`${column}ReversedCount`)},
    COALESCE(sum(events.amount) FILTER (WHERE events.reversed AND ${since}), 0) AS ${sql.identifier(`${column}ReversedAmount`)}`;
}

function periodSums(column: 'today' | 'week' | 'month') {
  return sql.join(['Count', 'Net', 'ReversedCount', 'ReversedAmount'].map((suffix) => {
    const name = sql.identifier(`${column}${suffix}`);
    return sql`COALESCE(sum(totals.${name}), 0)::text AS ${name}`;
  }), sql`, `);
}

export async function summaryRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
): Promise<SummaryGrain[]> {
  const visible = visiblePayments(scope);
  const siteScope = visibleSites(scope);
  const lateReversalSource = scope.role === 'owner'
    ? sql`NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = ${payments.id})`
    : sql`${payments.id} = ANY (ARRAY(
        SELECT reversed.payment_id FROM reversed
        WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
          AND NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = reversed.payment_id)
      ))`;
  return tx.execute<SummaryGrain>(sql`
    WITH RECURSIVE collector_groups AS (
      (SELECT ${payments.collectedSiteId} AS site_id, ${payments.recordedByAuthUserId} AS collector
        FROM ${payments} WHERE ${visible} AND ${payments.amountMinor} > 0
        ORDER BY ${payments.collectedSiteId}, ${payments.recordedByAuthUserId} LIMIT 1)
      UNION ALL
      SELECT next_group.site_id, next_group.collector
      FROM collector_groups previous
      CROSS JOIN LATERAL (
        SELECT ${payments.collectedSiteId} AS site_id, ${payments.recordedByAuthUserId} AS collector
        FROM ${payments}
        WHERE ${visible} AND ${payments.amountMinor} > 0
          AND (${payments.collectedSiteId}, ${payments.recordedByAuthUserId}) > (previous.site_id, previous.collector)
        ORDER BY ${payments.collectedSiteId}, ${payments.recordedByAuthUserId} LIMIT 1
      ) next_group
    ), site_clock AS MATERIALIZED (
      SELECT ${sites.id} AS site_id, ${sites.name} AS name, ${sites.timezone} AS timezone,
        now() AT TIME ZONE ${sites.timezone} AS local_now
      FROM ${sites}
      WHERE ${siteScope}
    ), window_start AS MATERIALIZED (
      SELECT min(least(date_trunc('week', site_clock.local_now), date_trunc('month', site_clock.local_now))
        AT TIME ZONE site_clock.timezone) AS since
      FROM site_clock
    ), recent_payments AS MATERIALIZED (
      SELECT ${payments.id} AS id, ${payments.collectedSiteId} AS site_id,
        ${payments.recordedByAuthUserId} AS collector, ${payments.receivedAt} AS received_at,
        ${payments.amountMinor} AS amount
      FROM ${payments}
      WHERE ${visible} AND ${payments.receivedAt} >= (SELECT window_start.since FROM window_start)
    ), reversed AS MATERIALIZED (
      SELECT ${paymentReversals.paymentId} AS payment_id, ${paymentReversals.reversedAt} AS reversed_at
      FROM ${paymentReversals}
      WHERE ${paymentReversals.organizationId} = ${scope.organizationId}
        AND (${paymentReversals.reversedAt} >= (SELECT window_start.since FROM window_start)
          OR ${paymentReversals.paymentId} = ANY (ARRAY(SELECT recent_payments.id FROM recent_payments)))
    ), recent AS MATERIALIZED (
      SELECT recent_payments.site_id, recent_payments.collector, recent_payments.received_at AS event_time,
        false AS reversed, recent_payments.amount
      FROM recent_payments
      LEFT JOIN reversed ON reversed.payment_id = recent_payments.id
      WHERE reversed.payment_id IS NULL
      UNION ALL
      SELECT recent_payments.site_id, recent_payments.collector, reversed.reversed_at, true, recent_payments.amount
      FROM recent_payments
      JOIN reversed ON reversed.payment_id = recent_payments.id
      WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
      UNION ALL
      SELECT ${payments.collectedSiteId}, ${payments.recordedByAuthUserId}, reversed.reversed_at, true,
        ${payments.amountMinor}
      FROM ${payments}
      JOIN reversed ON reversed.payment_id = ${payments.id}
      WHERE ${visible}
        AND reversed.reversed_at >= (SELECT window_start.since FROM window_start)
        AND ${lateReversalSource}
    ), events AS (
      SELECT recent.site_id, recent.collector, recent.reversed, recent.amount,
        (recent.event_time AT TIME ZONE site_clock.timezone)::date AS event_day, site_clock.local_now
      FROM recent
      JOIN site_clock ON site_clock.site_id = recent.site_id
    ), recent_totals AS (
      SELECT events.site_id AS recent_site, events.collector AS recent_collector,
        ${periodTotals('day', 'today')},
        ${periodTotals('week', 'week')},
        ${periodTotals('month', 'month')}
      FROM events GROUP BY events.site_id, events.collector
    ), totals AS (
      SELECT collector_groups.site_id, collector_groups.collector, recent_totals.*
      FROM collector_groups
      LEFT JOIN recent_totals ON recent_totals.recent_site = collector_groups.site_id
        AND recent_totals.recent_collector = collector_groups.collector
    )
    SELECT totals.site_id AS "siteId", site_clock.name AS "siteName", totals.collector AS "authUserId",
      ${staffMemberships.contactEmail} AS email,
      ${periodSums('today')}, ${periodSums('week')}, ${periodSums('month')}
    FROM totals
    JOIN site_clock ON site_clock.site_id = totals.site_id
    LEFT JOIN ${staffMemberships} ON ${staffMemberships.organizationId} = ${scope.organizationId}
      AND ${staffMemberships.authUserId} = totals.collector AND ${staffMemberships.revokedAt} IS NULL
    GROUP BY totals.site_id, site_clock.name, totals.collector, ${staffMemberships.contactEmail}
  `);
}

type DashboardCashProjectionRow = {
  allReady: boolean;
  siteId: string | null;
  siteName: string | null;
  authUserId: string | null;
  email: string | null;
  todayCount: string | null;
  todayNet: string | null;
  todayReversedCount: string | null;
  todayReversedAmount: string | null;
  weekCount: string | null;
  weekNet: string | null;
  weekReversedCount: string | null;
  weekReversedAmount: string | null;
  monthCount: string | null;
  monthNet: string | null;
  monthReversedCount: string | null;
  monthReversedAmount: string | null;
};

function dashboardCashGrain(row: DashboardCashProjectionRow): SummaryGrain | null {
  if (row.siteId === null || row.siteName === null || row.authUserId === null) return null;
  const {
    todayCount,
    todayNet,
    todayReversedCount,
    todayReversedAmount,
    weekCount,
    weekNet,
    weekReversedCount,
    weekReversedAmount,
    monthCount,
    monthNet,
    monthReversedCount,
    monthReversedAmount,
  } = row;
  if (
    todayCount === null ||
    todayNet === null ||
    todayReversedCount === null ||
    todayReversedAmount === null ||
    weekCount === null ||
    weekNet === null ||
    weekReversedCount === null ||
    weekReversedAmount === null ||
    monthCount === null ||
    monthNet === null ||
    monthReversedCount === null ||
    monthReversedAmount === null
  )
    return null;
  return {
    siteId: row.siteId,
    siteName: row.siteName,
    authUserId: row.authUserId,
    email: row.email,
    todayCount,
    todayNet,
    todayReversedCount,
    todayReversedAmount,
    weekCount,
    weekNet,
    weekReversedCount,
    weekReversedAmount,
    monthCount,
    monthNet,
    monthReversedCount,
    monthReversedAmount,
  };
}

async function dashboardCashProjectionRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
): Promise<{ ready: boolean; rows: SummaryGrain[] }> {
  const siteScope = visibleSites(scope);
  const rows = await tx.execute<DashboardCashProjectionRow>(sql`
    WITH site_clock AS MATERIALIZED (
      SELECT ${sites.id} AS site_id, ${sites.name} AS name,
        date_trunc('day', now() AT TIME ZONE ${sites.timezone})::date AS day_start,
        date_trunc('week', now() AT TIME ZONE ${sites.timezone})::date AS week_start,
        date_trunc('month', now() AT TIME ZONE ${sites.timezone})::date AS month_start,
        site_state.ready AS ready
      FROM ${sites}
      LEFT JOIN app.dashboard_cash_site_state site_state
        ON site_state.organization_id = ${sites.organizationId}
        AND site_state.site_id = ${sites.id}
      WHERE ${siteScope}
    ), readiness AS MATERIALIZED (
      SELECT NOT EXISTS (
        SELECT 1 FROM site_clock WHERE site_clock.ready IS NOT TRUE
      ) AS all_ready
    ), collector_totals AS MATERIALIZED (
      SELECT site_clock.site_id, collectors.collector_auth_user_id AS collector,
        COALESCE(sum(daily.net_count) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_count,
        COALESCE(sum(daily.net_amount_minor) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_net,
        COALESCE(sum(daily.reversed_count) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_reversed_count,
        COALESCE(sum(daily.reversed_amount_minor) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_reversed_amount,
        COALESCE(sum(daily.net_count) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_count,
        COALESCE(sum(daily.net_amount_minor) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_net,
        COALESCE(sum(daily.reversed_count) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_reversed_count,
        COALESCE(sum(daily.reversed_amount_minor) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_reversed_amount,
        COALESCE(sum(daily.net_count) FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_count,
        COALESCE(sum(daily.net_amount_minor) FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_net,
        COALESCE(sum(daily.reversed_count) FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_reversed_count,
        COALESCE(sum(daily.reversed_amount_minor) FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_reversed_amount
      FROM site_clock
      JOIN app.dashboard_cash_collectors collectors
        ON collectors.organization_id = ${scope.organizationId}
        AND collectors.site_id = site_clock.site_id
      LEFT JOIN app.dashboard_cash_daily daily
        ON daily.organization_id = collectors.organization_id
        AND daily.site_id = collectors.site_id
        AND daily.collector_auth_user_id = collectors.collector_auth_user_id
        AND daily.event_day >= least(site_clock.week_start, site_clock.month_start)
      WHERE (SELECT r.all_ready FROM readiness AS r) IS TRUE
      GROUP BY site_clock.site_id, collectors.collector_auth_user_id
    )
    SELECT readiness.all_ready AS "allReady",
      collector_totals.site_id AS "siteId",
      site_clock.name AS "siteName",
      collector_totals.collector AS "authUserId",
      ${staffMemberships.contactEmail} AS email,
      collector_totals.today_count AS "todayCount",
      collector_totals.today_net AS "todayNet",
      collector_totals.today_reversed_count AS "todayReversedCount",
      collector_totals.today_reversed_amount AS "todayReversedAmount",
      collector_totals.week_count AS "weekCount",
      collector_totals.week_net AS "weekNet",
      collector_totals.week_reversed_count AS "weekReversedCount",
      collector_totals.week_reversed_amount AS "weekReversedAmount",
      collector_totals.month_count AS "monthCount",
      collector_totals.month_net AS "monthNet",
      collector_totals.month_reversed_count AS "monthReversedCount",
      collector_totals.month_reversed_amount AS "monthReversedAmount"
    FROM readiness
    LEFT JOIN collector_totals ON true
    LEFT JOIN site_clock ON site_clock.site_id = collector_totals.site_id
    LEFT JOIN ${staffMemberships}
      ON ${staffMemberships.organizationId} = ${scope.organizationId}
      AND ${staffMemberships.authUserId} = collector_totals.collector
      AND ${staffMemberships.revokedAt} IS NULL
  `);
  if (rows.length === 0 || rows.some((row) => row.allReady !== true)) return { ready: false, rows: [] };
  const grains: SummaryGrain[] = [];
  for (const row of rows) {
    if (row.siteId === null) continue;
    const grain = dashboardCashGrain(row);
    if (grain === null) return { ready: false, rows: [] };
    grains.push(grain);
  }
  return { ready: true, rows: grains };
}

function windowTotals(period: 'day' | 'week' | 'month', column: 'today' | 'week' | 'month') {
  const start = sql`date_trunc(${sql.raw(`'${period}'`)}, events.local_now)`;
  const received = sql`NOT events.reversed AND events.received_day >= ${start}`;
  const reversal = sql`events.reversal_day >= ${start}`;
  return sql`
    count(*) FILTER (WHERE ${received}) AS ${sql.identifier(`${column}Count`)},
    COALESCE(sum(events.amount) FILTER (WHERE ${received}), 0) AS ${sql.identifier(`${column}Net`)},
    count(*) FILTER (WHERE ${reversal}) AS ${sql.identifier(`${column}ReversedCount`)},
    COALESCE(sum(events.amount) FILTER (WHERE ${reversal}), 0) AS ${sql.identifier(`${column}ReversedAmount`)}`;
}

const NIL_UUID = '00000000-0000-0000-0000-000000000000';

function collectorGroups(visible: ReturnType<typeof visiblePayments>, seed: 'anchored' | 'seeded') {
  const nextGroup: SQL = sql`
      SELECT next_group.site_id, next_group.collector${seed === 'seeded' ? sql`, false` : sql``}
      FROM collector_groups previous
      CROSS JOIN LATERAL (
        SELECT ${payments.collectedSiteId} AS site_id, ${payments.recordedByAuthUserId} AS collector
        FROM ${payments}
        WHERE ${visible} AND ${payments.amountMinor} > 0
          AND (${payments.collectedSiteId}, ${payments.recordedByAuthUserId}) > (previous.site_id, previous.collector)
        ORDER BY ${payments.collectedSiteId}, ${payments.recordedByAuthUserId} LIMIT 1
      ) next_group`;
  if (seed === 'seeded') {
    return sql`collector_groups(site_id, collector, seed) AS (
      SELECT ${NIL_UUID}::uuid, ${NIL_UUID}::uuid, true
      UNION ALL
      ${nextGroup}
    )`;
  }
  return sql`collector_groups AS (
      (SELECT ${payments.collectedSiteId} AS site_id, ${payments.recordedByAuthUserId} AS collector
        FROM ${payments} WHERE ${visible} AND ${payments.amountMinor} > 0
        ORDER BY ${payments.collectedSiteId}, ${payments.recordedByAuthUserId} LIMIT 1)
      UNION ALL
      ${nextGroup}
    )`;
}

async function singlePassSummaryRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
): Promise<SummaryGrain[]> {
  return windowEventRows(tx, scope, 'anchored');
}

async function boundedSummaryRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
): Promise<SummaryGrain[]> {
  return windowEventRows(tx, scope, 'seeded');
}

async function windowEventRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  seed: 'anchored' | 'seeded',
): Promise<SummaryGrain[]> {
  const visible = visiblePayments(scope);
  const siteScope = visibleSites(scope);
  const lateReversalSource = scope.role === 'owner'
    ? sql`NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = ${payments.id})`
    : sql`${payments.id} = ANY (ARRAY(
        SELECT reversed.payment_id FROM reversed
        WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
          AND NOT EXISTS (SELECT 1 FROM recent_payments WHERE recent_payments.id = reversed.payment_id)
      ))`;
  return tx.execute<SummaryGrain>(sql`
    WITH RECURSIVE ${collectorGroups(visible, seed)}, site_clock AS MATERIALIZED (
      SELECT ${sites.id} AS site_id, ${sites.name} AS name, ${sites.timezone} AS timezone,
        now() AT TIME ZONE ${sites.timezone} AS local_now
      FROM ${sites}
      WHERE ${siteScope}
    ), window_start AS MATERIALIZED (
      SELECT min(least(date_trunc('week', site_clock.local_now), date_trunc('month', site_clock.local_now))
        AT TIME ZONE site_clock.timezone) AS since
      FROM site_clock
    ), recent_payments AS MATERIALIZED (
      SELECT ${payments.id} AS id, ${payments.collectedSiteId} AS site_id,
        ${payments.recordedByAuthUserId} AS collector, ${payments.receivedAt} AS received_at,
        ${payments.amountMinor} AS amount
      FROM ${payments}
      WHERE ${visible} AND ${payments.receivedAt} >= (SELECT window_start.since FROM window_start)
    ), reversed AS MATERIALIZED (
      SELECT ${paymentReversals.paymentId} AS payment_id, ${paymentReversals.reversedAt} AS reversed_at
      FROM ${paymentReversals}
      WHERE ${paymentReversals.organizationId} = ${scope.organizationId}
        AND (${paymentReversals.reversedAt} >= (SELECT window_start.since FROM window_start)
          OR ${paymentReversals.paymentId} = ANY (ARRAY(SELECT recent_payments.id FROM recent_payments)))
    ), window_events AS (
      SELECT recent_payments.site_id, recent_payments.collector, recent_payments.amount,
        recent_payments.received_at, reversed.payment_id IS NOT NULL AS reversed,
        CASE WHEN reversed.reversed_at >= (SELECT window_start.since FROM window_start)
          THEN reversed.reversed_at END AS counted_reversal_at
      FROM recent_payments
      LEFT JOIN reversed ON reversed.payment_id = recent_payments.id
      UNION ALL
      SELECT ${payments.collectedSiteId}, ${payments.recordedByAuthUserId}, ${payments.amountMinor},
        NULL::timestamptz, true, reversed.reversed_at
      FROM ${payments}
      JOIN reversed ON reversed.payment_id = ${payments.id}
      WHERE ${visible}
        AND reversed.reversed_at >= (SELECT window_start.since FROM window_start)
        AND ${lateReversalSource}
    ), events AS (
      SELECT window_events.site_id, window_events.collector, window_events.amount, window_events.reversed,
        (window_events.received_at AT TIME ZONE site_clock.timezone)::date AS received_day,
        (window_events.counted_reversal_at AT TIME ZONE site_clock.timezone)::date AS reversal_day,
        site_clock.local_now
      FROM window_events
      JOIN site_clock ON site_clock.site_id = window_events.site_id
    ), recent_totals AS (
      SELECT events.site_id AS recent_site, events.collector AS recent_collector,
        ${windowTotals('day', 'today')},
        ${windowTotals('week', 'week')},
        ${windowTotals('month', 'month')}
      FROM events GROUP BY events.site_id, events.collector
    ), totals AS (
      SELECT collector_groups.site_id, collector_groups.collector, recent_totals.*
      FROM collector_groups
      LEFT JOIN recent_totals ON recent_totals.recent_site = collector_groups.site_id
        AND recent_totals.recent_collector = collector_groups.collector
      ${seed === 'seeded' ? sql`WHERE NOT collector_groups.seed` : sql``}
    )
    SELECT totals.site_id AS "siteId", site_clock.name AS "siteName", totals.collector AS "authUserId",
      ${staffMemberships.contactEmail} AS email,
      ${periodSums('today')}, ${periodSums('week')}, ${periodSums('month')}
    FROM totals
    JOIN site_clock ON site_clock.site_id = totals.site_id
    LEFT JOIN ${staffMemberships} ON ${staffMemberships.organizationId} = ${scope.organizationId}
      AND ${staffMemberships.authUserId} = totals.collector AND ${staffMemberships.revokedAt} IS NULL
    GROUP BY totals.site_id, site_clock.name, totals.collector, ${staffMemberships.contactEmail}
  `);
}

export const summaryRowCandidates = {
  legacy: summaryRows,
  single_pass: singlePassSummaryRows,
  bounded: boundedSummaryRows,
} as const;

export type SummaryRowCandidate = keyof typeof summaryRowCandidates;

const activeSummaryRowCandidate: SummaryRowCandidate = 'legacy';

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
    database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(
      database,
    ),
  ) {}

  async periods(
    user: AuthenticatedUser,
    organizationId: string,
    query: FinancialQuery,
  ) {
    return this.periodsForRequest(user, () => ({
      organizationId: organizationHeader(organizationId),
      query,
    }));
  }

  async periodsForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: FinancialQuery },
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(
          scope,
          { resource: 'memberships', permission: 'periods.read' },
          false,
          this.rbacRollout,
        );
        return page(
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
        );
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  async payments(
    user: AuthenticatedUser,
    organizationId: string,
    query: PaymentQuery,
  ) {
    return this.paymentsForRequest(user, () => ({ organizationId, query }));
  }

  async paymentsForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; query: PaymentQuery },
    budget?: IdentityReadBudget,
    emitWorkspace?: (workspace: SelectedWorkspace) => void,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, query } = input();
        const combined = emitWorkspace
          ? await resolveScopeWithWorkspace(tx, user, organizationId, this.rbacRollout)
          : undefined;
        const scope = combined?.scope ?? await resolveScope(tx, user.id, organizationId);
        if ((emitWorkspace || query.view === 'ledger') && scope.role !== 'owner')
          throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
        if (emitWorkspace && query.view !== 'ledger')
          throw new CustomerDomainError('VALIDATION_ERROR');
        assertCustomerPermission(
          scope,
          {
            resource: 'memberships',
            permission: 'payments.read',
            ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
          },
          false,
          this.rbacRollout,
        );
        assertCustomerPermission(
          scope,
          {
            resource: 'memberships',
            permission: 'periods.read',
            ...(query.siteId === undefined ? {} : { siteId: query.siteId }),
          },
          false,
          this.rbacRollout,
        );
        if (scope.role === 'owner') {
          await runObservedDatabaseTransaction('staff_admin_scope_bind', async () =>
            bindStaffAdminScope(tx, scope),
          );
        }
        if (emitWorkspace) {
          const workspace = combined?.workspace;
          if (!workspace || workspace.organization.role !== 'owner')
            throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
          await reserveReadStatement(tx, budget);
          emitWorkspace(workspace);
        } else {
          await reserveReadStatement(tx, budget);
        }
        const collectorId = query.view === 'ledger' ? query.recordedByAuthUserId : undefined;
        const { rows, selectedCollector } = await runObservedDatabaseTransaction('payments_ledger', async () => {
          const pageRows = await runObservedDatabaseTransaction('payments_ledger_page', async () =>
            ledgerPage(tx, scope, query),
          );
          const rows = pageRows.map(paymentResource);
          if (collectorId === undefined) return { rows, selectedCollector: undefined };
          const first = rows[0]?.recordedBy;
          if (first) return { rows, selectedCollector: first.identified ? ledgerCollector(collectorId, first) : null };
          await reserveReadStatement(tx, budget);
          const fallback = await runObservedDatabaseTransaction('payments_ledger_collector_fallback', async () =>
            selectedLedgerCollector(tx, scope, collectorId),
          );
          return { rows, selectedCollector: fallback };
        });
        const ledger = page(rows, query);
        if (query.beforeId) {
          ledger.items.reverse();
          ledger.hasMore = rows.length > 0;
        }
        return selectedCollector === undefined ? ledger : { ...ledger, selectedCollector };
      }, budget && emitWorkspace ? { ...budget, lane: 'heavy' } : budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  async summary(user: AuthenticatedUser, organizationId: string) {
    return this.summaryForRequest(user, () => organizationHeader(organizationId));
  }

  async summaryForRequest(
    user: AuthenticatedUser,
    input: () => string,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const organizationId = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, cashSummaryPermission, false, this.rbacRollout);
        return this.readSummary(tx, scope);
      }, undefined, undefined, 'heavy');
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  async readSummary(tx: DatabaseTransaction, scope: CustomerScope, beforeRows?: () => Promise<void>) {
    if (scope.role === 'owner') {
      await runObservedDatabaseTransaction('staff_admin_scope_bind', async () =>
        bindStaffAdminScope(tx, scope),
      );
      await beforeRows?.();
    }
    return this.readLegacySummary(tx, scope);
  }

  async readDashboardCashSummary(
    tx: DatabaseTransaction,
    scope: CustomerScope,
    beforeExpensiveRead?: () => Promise<void>,
  ) {
    if (scope.role === 'owner') {
      await runObservedDatabaseTransaction('staff_admin_scope_bind', async () =>
        bindStaffAdminScope(tx, scope),
      );
      await beforeExpensiveRead?.();
    }
    const projection = await runObservedDatabaseTransaction('dashboard_cash_projection_rows', async () =>
      dashboardCashProjectionRows(tx, scope),
    );
    if (!projection.ready) {
      await beforeExpensiveRead?.();
      return this.readLegacySummary(tx, scope);
    }
    return summarize(projection.rows);
  }

  private async readLegacySummary(tx: DatabaseTransaction, scope: CustomerScope) {
    const rows = await runObservedDatabaseTransaction('payments_summary_rows', async () =>
      summaryRowCandidates[activeSummaryRowCandidate](tx, scope),
    );
    return summarize(rows);
  }

  async period(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.periodForRequest(user, () => ({
      organizationId: organizationHeader(organizationId),
      id: uuid(id),
    }));
  }

  async periodForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string },
    checkout = false,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(
          scope,
          { resource: 'memberships', permission: 'periods.read' },
          false,
          this.rbacRollout,
        );
        const period = await readPeriod(tx, scope, id);
        if (!checkout) return period;
        if (!period.paymentId || !isCustomerPermissionEffective(scope,
          { resource: 'memberships', permission: 'payments.read' }, this.rbacRollout)) {
          return { period, receipt: null };
        }
        const paymentId = period.paymentId;
        const [payment] = await tx.transaction(async (section) => {
          await section.execute(sql`SET LOCAL statement_timeout = '2s'`);
          return section.select({
            id: payments.id, amount: payments.amountMinor, receivedAt: payments.receivedAt,
            reversalId: paymentReversals.id,
          }).from(payments)
            .innerJoin(sites, and(eq(sites.organizationId, payments.organizationId), eq(sites.id, payments.collectedSiteId)))
            .leftJoin(paymentReversals, and(eq(paymentReversals.organizationId, payments.organizationId),
              eq(paymentReversals.paymentId, payments.id)))
            .where(and(eq(payments.organizationId, organizationId), eq(payments.membershipPeriodId, id),
              eq(payments.id, paymentId)));
        }).catch((error: unknown) => {
          if (!isRecoverableReceiptTimeout(error)) throw error;
          return [];
        });
        return { period, receipt: payment ? {
          id: payment.id, amountMinor: payment.amount.toString(),
          receivedAt: payment.receivedAt.toISOString(), reversed: payment.reversalId !== null,
        } : null };
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }

  async payment(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.paymentForRequest(user, () => ({ organizationId: organizationHeader(organizationId), id: uuid(id) }));
  }

  async paymentForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string },
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(
          scope,
          { resource: 'memberships', permission: 'payments.read' },
          false,
          this.rbacRollout,
        );
        assertCustomerPermission(
          scope,
          { resource: 'memberships', permission: 'periods.read' },
          false,
          this.rbacRollout,
        );
        if (scope.role === 'owner') await bindStaffAdminScope(tx, scope);
        return readPayment(tx, scope, id);
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) {
        throw new HttpException(error.getResponse(), error.getStatus());
      }
      throw translateCustomerDatabaseError(error);
    }
  }
}
