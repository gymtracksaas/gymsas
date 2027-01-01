import { receiptNumberColumn, receiptSnapshotColumn, receiptSnapshotFields } from './receipt-snapshot.js';
import { feeDecisionColumn, type PaidFee } from '../fees/fee-collection.js';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, inArray, lte, or, sql, type SQL } from 'drizzle-orm';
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
  customers,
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
import { readReceiptDetails, type ReceiptDetails } from './receipt-details.js';
import { readCorrection, type PaymentCorrection } from './payment-correction.js';
import { paidOfferColumn } from '../offers/plan-offers.js';
import { paidPricesColumn, type PaidPrices } from './price-change.js';
import { periodQuote } from './quote.js';
import type { FinancialQuery, PaymentQuery, PaymentState } from './validation.js';

export function periodState() {
  return sql<PaymentState>`CASE
    WHEN ${membershipPeriods.status} = 'cancelled' THEN 'cancelled'
    WHEN ${membershipPeriods.status} = 'exempt' THEN 'exempt'
    WHEN ${periodSettlements.id} IS NOT NULL THEN 'paid'
    WHEN ${membershipPeriods.dueDate} < (now() AT TIME ZONE ${sites.timezone})::date THEN 'overdue'
    ELSE 'unpaid' END`;
}

function visiblePeriodState() {
  return sql<PaymentState | null>`CASE WHEN ${membershipPeriods.id} IS NOT NULL THEN ${periodState()} END`;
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
    periodFilters(query),
  );
}

function periodFilters(query: FinancialQuery) {
  return and(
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

function receivedDateFilters(query: PaymentQuery, timezone: SQL | AnyPgColumn) {
  return and(
    query.receivedFrom === undefined
      ? undefined
      : and(
          sql`${payments.receivedAt} >= (${query.receivedFrom}::date::timestamp AT TIME ZONE 'UTC') - interval '1 day'`,
          sql`(${payments.receivedAt} AT TIME ZONE ${timezone})::date >= ${query.receivedFrom}::date`,
        ),
    query.receivedTo === undefined
      ? undefined
      : and(
          sql`${payments.receivedAt} < ((${query.receivedTo}::date + 1)::timestamp AT TIME ZONE 'UTC') + interval '1 day'`,
          sql`(${payments.receivedAt} AT TIME ZONE ${timezone})::date <= ${query.receivedTo}::date`,
        ),
  );
}

function collectedPredicate(scope: CustomerScope) {
  return customerPredicate(scope, { organizationId: payments.organizationId, siteId: payments.collectedSiteId });
}

function memberPayments(scope: CustomerScope, memberId: string) {
  return sql`${payments.id} = ANY(ARRAY(
    SELECT paid.id FROM ${membershipPeriods}
    JOIN app.payments AS paid ON paid.organization_id = ${membershipPeriods.organizationId}
      AND paid.membership_period_id = ${membershipPeriods.id}
    WHERE ${and(customerPredicate(scope, membershipPeriods), eq(membershipPeriods.customerId, memberId))}
    UNION ALL
    SELECT ${payments.id} FROM ${payments}
    WHERE ${and(collectedPredicate(scope), sql`${payments}.customer_id = ${memberId}::uuid`)}
  ))`;
}

function payingMember(payerId: SQL) {
  return sql`${customers.id} = CASE WHEN ${membershipPeriods.customerId} IS NOT NULL
    THEN ${membershipPeriods.customerId} ELSE ${payerId} END`;
}

type PeriodPlan = { id: string; name: string | null } | null;

function periodPlanColumn(included: boolean): SQL<PeriodPlan> {
  if (!included) return sql<PeriodPlan>`NULL::jsonb`;
  return sql<PeriodPlan>`(
    SELECT jsonb_build_object('id', m.membership_plan_id, 'name', p.name)
    FROM app.memberships AS m
    LEFT JOIN app.membership_plans AS p ON p.organization_id = m.organization_id AND p.id = m.membership_plan_id
    WHERE m.organization_id = ${membershipPeriods.organizationId} AND m.id = ${membershipPeriods.membershipId}
  )`;
}

type CashReturn = {
  status: 'not_recorded' | 'pending' | 'returned' | 'none';
  heldMinor: string;
  dueMinor: string;
  returned: { amountMinor: string; returnedAt: string; source: 'drawer' | 'other'; personId: string; personName: string | null } | null;
};

function replacedByColumn() {
  return sql<string | null>`(
    SELECT link.payment_id FROM app.payment_replacements AS link
    WHERE link.organization_id = ${payments.organizationId} AND link.replaces_payment_id = ${payments.id}
  )`;
}

function replacesColumn() {
  return sql<string | null>`(
    SELECT link.replaces_payment_id FROM app.payment_replacements AS link
    WHERE link.organization_id = ${payments.organizationId} AND link.payment_id = ${payments.id}
  )`;
}

function cashReturnColumn(scope: CustomerScope): SQL<CashReturn | null> {
  if (scope.role !== 'owner') return sql<CashReturn | null>`NULL::jsonb`;
  return sql<CashReturn | null>`CASE WHEN ${paymentReversals.id} IS NOT NULL THEN (
    SELECT jsonb_build_object(
      'status', CASE
        WHEN cash.due_minor > 0 AND NOT ${paymentReversals}.cash_return_tracked AND ${replacedByColumn()} IS NULL THEN 'not_recorded'
        WHEN cash.due_minor > 0 THEN 'pending'
        WHEN movement.id IS NOT NULL THEN 'returned'
        ELSE 'none' END,
      'heldMinor', cash.held_minor::text,
      'dueMinor', cash.due_minor::text,
      'returned', CASE WHEN movement.id IS NOT NULL THEN jsonb_build_object(
        'amountMinor', (-movement.amount_minor)::text,
        'returnedAt', movement.occurred_at,
        'source', movement.source,
        'personId', movement.person_auth_user_id,
        'personName', (
          SELECT person.display_name FROM app.staff_memberships AS person
          WHERE person.organization_id = movement.organization_id AND person.auth_user_id = movement.person_auth_user_id
          ORDER BY (person.revoked_at IS NULL) DESC, person.created_at DESC, person.id DESC LIMIT 1
        )
      ) END
    )
    FROM private.payment_cash_position(${payments.organizationId}, ${payments.id}) AS cash
    LEFT JOIN app.cash_movements AS movement ON movement.organization_id = ${payments.organizationId}
      AND movement.payment_id = ${payments.id} AND movement.kind = 'returned'
  ) END`;
}

type ListedCorrection = {
  replacesPaymentId: string | null;
  replacedByPaymentId: string | null;
  cashDueMinor: string;
  cashReturnTracked: boolean;
};

const listedCorrection = sql<ListedCorrection | null>`marks.correction`;

function listedCorrections(scope: CustomerScope, pageIds: SQL): SQL {
  if (scope.role !== 'owner') return sql`(SELECT NULL::uuid AS payment_id, NULL::jsonb AS correction WHERE false) AS marks`;
  return sql`(
    SELECT mark.payment_id, jsonb_build_object(
      'replacesPaymentId', mark.replaces_payment_id,
      'replacedByPaymentId', mark.replaced_by_payment_id,
      'cashDueMinor', mark.cash_due_minor::text,
      'cashReturnTracked', mark.cash_return_tracked
    ) AS correction
    FROM private.payment_corrections(${scope.organizationId}::uuid, ARRAY(${pageIds})) AS mark
  ) AS marks`;
}

function cashReturnResource(cashReturn: CashReturn | null | undefined): CashReturn | null {
  if (!cashReturn) return null;
  const { returned } = cashReturn;
  return { ...cashReturn, returned: returned && { ...returned, returnedAt: new Date(returned.returnedAt).toISOString() } };
}

function periodRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  query: FinancialQuery,
  includePlan = false,
) {
  return tx
    .select({
      period: membershipPeriods,
      plan: periodPlanColumn(includePlan),
      feeDecision: includePlan ? feeDecisionColumn(membershipPeriods.organizationId, membershipPeriods.siteId, membershipPeriods.customerId) : sql<null>`NULL::jsonb`,
      insuranceDue: includePlan ? sql<boolean>`EXISTS (
        SELECT 1 FROM app.organization_insurance_settings insurance_settings
        WHERE insurance_settings.organization_id = ${membershipPeriods.organizationId} AND insurance_settings.enabled
      ) AND EXISTS (SELECT 1 FROM app.customers customer WHERE customer.organization_id = ${membershipPeriods.organizationId}
        AND customer.id = ${membershipPeriods.customerId})
      AND NOT EXISTS (SELECT 1 FROM app.member_insurance_periods insurance
        WHERE insurance.organization_id = ${membershipPeriods.organizationId} AND insurance.customer_id = ${membershipPeriods.customerId}
          AND insurance.cancelled_at IS NULL
          AND (insurance.ends_on IS NULL OR insurance.ends_on >= (now() AT TIME ZONE ${sites.timezone})::date)
      )` : sql<boolean>`false`,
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

function paidFeesColumn(paymentId: SQL | AnyPgColumn, organizationId: SQL | AnyPgColumn) {
  return sql<PaidFee[] | null>`(SELECT jsonb_agg(jsonb_build_object('id',fee.fee_id,'name',fee.name,'quantity',fee.quantity,'unitMinor',fee.unit_minor::text,'amountMinor',fee.amount_minor::text) ORDER BY fee.payment_position)
    FROM app.member_fee_payments fee WHERE fee.organization_id = ${organizationId} AND fee.payment_id = ${paymentId})`;
}

function insuranceAmountColumn(paymentId: SQL | AnyPgColumn, organizationId: SQL | AnyPgColumn) {
  return sql<string | null>`(SELECT insurance.price_minor::text FROM app.member_insurance_periods insurance
    WHERE insurance.organization_id = ${organizationId} AND insurance.payment_id = ${paymentId})`;
}

async function firstLedgerPage(tx: DatabaseTransaction, scope: CustomerScope, limit: number): Promise<PaymentRow[]> {
  const rows = await tx.select({
    payment: {
      id: sql<string>`ledger.id`,
      organizationId: sql<string>`ledger.organization_id`,
      membershipPeriodId: sql<string>`ledger.membership_period_id`,
      amountMinor: sql`ledger.amount_minor`.mapWith(payments.amountMinor),
      currency: sql<string>`ledger.currency`,
      method: sql<'cash'>`ledger.method`,
      receivedAt: sql`ledger.received_at`.mapWith(payments.receivedAt),
      recordedAt: sql`ledger.recorded_at`.mapWith(payments.recordedAt),
      recordedByAuthUserId: sql<string>`ledger.recorded_by_auth_user_id`,
      collectedSiteId: sql<string>`ledger.collected_site_id`,
      backdateReason: sql<string | null>`ledger.backdate_reason`,
    },
    memberId: sql<string>`ledger.member_id`,
    membershipId: sql<string>`ledger.membership_id`,
    memberCode: customers.memberCode,
    insuranceAmountMinor: insuranceAmountColumn(sql`ledger.id`, sql`ledger.organization_id`),
    fees: paidFeesColumn(sql`ledger.id`, sql`ledger.organization_id`),
    receiptNumber: receiptNumberColumn(sql`ledger.organization_id`,sql`ledger.id`),
    state: sql<PaymentState>`ledger.period_state`,
    reversal: {
      id: sql<string>`ledger.reversal_id`,
      organizationId: sql<string>`ledger.organization_id`,
      paymentId: sql<string>`ledger.id`,
      reversedByAuthUserId: sql<string>`ledger.reversed_by_auth_user_id`,
      reason: sql<string>`ledger.reason`,
      reversedAt: sql`ledger.reversed_at`.mapWith(paymentReversals.reversedAt),
    },
    correction: sql<ListedCorrection | null>`ledger.correction`,
    recordedByEmail: sql<string | null>`ledger.contact_email`,
    recordedByName: sql<string | null>`ledger.display_name`,
    recordedByRole: sql<'owner' | 'manager' | null>`ledger.collector_role`,
    recordedByMembershipId: sql<string | null>`ledger.collector_id`,
  }).from(sql`(
    WITH page AS MATERIALIZED (
      SELECT * FROM private.payment_ledger_first_page(${scope.organizationId}::uuid, ${limit}::integer) LIMIT ${limit}::integer
    )
    SELECT page.*, marks.correction FROM page
    LEFT JOIN ${listedCorrections(scope, sql`SELECT page.id FROM page`)} ON marks.payment_id = page.id
  ) AS ledger`)
    .leftJoin(customers, and(
      sql`${customers.organizationId} = ledger.organization_id`,
      sql`${customers.id} = ledger.member_id`,
    ))
    .orderBy(sql`ledger.recorded_at DESC, ledger.id DESC`);
  return rows.map(row => ({ ...row, reversal: row.reversal?.id ? row.reversal : null }));
}

function ledgerPage(tx: DatabaseTransaction, scope: CustomerScope, query: PaymentQuery) {
  const filtersPeriod =
    query.membershipId !== undefined ||
    query.dateFrom !== undefined ||
    query.dateTo !== undefined ||
    query.state !== undefined ||
    (query.periodId !== undefined && (scope.role !== 'owner' || query.memberId !== undefined));
  const everyMemberPayment = query.memberId !== undefined && !filtersPeriod;
  const filtersReceivedDate = query.receivedFrom !== undefined || query.receivedTo !== undefined;
  const collectionSiteMayBeHidden = scope.role !== 'owner' && (filtersPeriod || everyMemberPayment);
  const needsPeriodSiteJoin = query.state === 'overdue' || query.state === 'unpaid' ||
    (collectionSiteMayBeHidden && filtersReceivedDate);

  if (query.view === 'ledger' && scope.role === 'owner' && !filtersPeriod && !everyMemberPayment && !filtersReceivedDate &&
      !query.siteId && !query.periodId && !query.recordedByAuthUserId && !query.reversal &&
      !query.afterId && !query.beforeId && query.offset === 0) {
    return firstLedgerPage(tx, scope, query.limit + 1);
  }

  const base = tx
    .select({ payment: getTableColumns(payments), payerId: sql<string | null>`${payments}.customer_id`.as("payer_id") })
    .from(payments)
    .$dynamic();

  const ownPeriod = and(
    eq(membershipPeriods.organizationId, payments.organizationId),
    eq(membershipPeriods.id, payments.membershipPeriodId),
  );
  const periodSite = and(
    eq(sites.organizationId, membershipPeriods.organizationId),
    eq(sites.id, membershipPeriods.siteId),
  );
  if (filtersPeriod) base.innerJoin(membershipPeriods, ownPeriod);
  else if (needsPeriodSiteJoin) base.leftJoin(membershipPeriods, ownPeriod);
  if (filtersPeriod && needsPeriodSiteJoin) base.innerJoin(sites, periodSite);
  else if (needsPeriodSiteJoin) base.leftJoin(sites, periodSite);
  if (filtersReceivedDate) {
    base.leftJoin(
      collectionSites,
      and(
        eq(collectionSites.organizationId, payments.organizationId),
        eq(collectionSites.id, payments.collectedSiteId),
      ),
    );
  }

  const pageFilters = and(
    filtersPeriod
      ? and(customerPredicate(scope, membershipPeriods), periodFilters(query))
      : query.memberId !== undefined ? memberPayments(scope, query.memberId) : and(
          collectedPredicate(scope),
          query.periodId === undefined
            ? undefined
            : eq(payments.membershipPeriodId, query.periodId),
        ),
    query.siteId === undefined
      ? undefined
      : eq(payments.collectedSiteId, query.siteId),
    query.recordedByAuthUserId === undefined
      ? undefined
      : eq(payments.recordedByAuthUserId, query.recordedByAuthUserId),
    receivedDateFilters(query, collectionSiteMayBeHidden
      ? sql`COALESCE(${collectionSites.timezone}, ${sites.timezone})`
      : collectionSites.timezone),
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
  const rows = tx.$with('ledger_page').as(base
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
    .offset(query.offset));
  const collector = paymentCollector(tx, rows.payment);
  return tx
    .with(rows)
    .select({
      payment: { ...rows.payment },
      collectionSiteId: collectionSites.id,
      memberId: sql<string | null>`COALESCE(${membershipPeriods.customerId}, ${customers.id})`,
      membershipId: membershipPeriods.membershipId,
      memberCode: customers.memberCode,
      insuranceAmountMinor: insuranceAmountColumn(rows.payment.id, rows.payment.organizationId),
      fees: paidFeesColumn(rows.payment.id, rows.payment.organizationId),
      receiptNumber: receiptNumberColumn(rows.payment.organizationId,rows.payment.id),
      state: sql<PaymentState | null>`CASE WHEN ${rows.payerId} IS NOT NULL THEN CASE WHEN ${paymentReversals.id} IS NULL THEN 'paid' ELSE 'cancelled' END ELSE ${visiblePeriodState()} END`,
      reversal: paymentReversals,
      correction: listedCorrection,
      recordedByEmail: collector.contactEmail,
      recordedByName: collector.displayName,
      recordedByRole: collector.role,
      recordedByMembershipId: collector.id,
    })
    .from(rows)
    .leftJoin(
      membershipPeriods,
      and(
        eq(membershipPeriods.organizationId, rows.payment.organizationId),
        eq(membershipPeriods.id, rows.payment.membershipPeriodId),
      ),
    )
    .leftJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    )
    .leftJoin(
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
    .leftJoin(
      customers,
      and(
        eq(customers.organizationId, rows.payment.organizationId),
        payingMember(sql`${rows.payerId}`),
      ),
    )
    .leftJoin(listedCorrections(scope, sql`SELECT ${rows.payment.id} FROM ${rows}`), sql`marks.payment_id = ${rows.payment.id}`)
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

function paymentRow(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
) {
  const collector = paymentCollector(tx, payments);
  return tx
    .select({
      payment: payments,
      lateCash:sql<boolean>`private.payment_entered_late_cash(${payments.organizationId},${payments.id})`,
      collectionSiteId: collectionSites.id,
      memberId: sql<string | null>`COALESCE(${membershipPeriods.customerId}, ${customers.id})`,
      membershipId: membershipPeriods.membershipId,
      memberCode: customers.memberCode,
      insuranceAmountMinor: insuranceAmountColumn(payments.id, payments.organizationId),
      fees: paidFeesColumn(payments.id, payments.organizationId),
      receiptNumber: receiptNumberColumn(payments.organizationId,payments.id),
      receiptSnapshot: receiptSnapshotColumn(payments.organizationId,payments.id),
      state: sql<PaymentState | null>`CASE WHEN ${payments}.customer_id IS NOT NULL THEN CASE WHEN ${paymentReversals.id} IS NULL THEN 'paid' ELSE 'cancelled' END ELSE ${visiblePeriodState()} END`,
      reversal: paymentReversals,
      cashReturn: cashReturnColumn(scope),
      priceChange: paidPricesColumn(),
      offer: paidOfferColumn(),
      replacesPaymentId: replacesColumn(),
      replacedByPaymentId: replacedByColumn(),
      recordedByEmail: collector.contactEmail,
      recordedByName: collector.displayName,
      recordedByRole: collector.role,
      recordedByMembershipId: collector.id,
    })
    .from(payments)
    .leftJoin(
      membershipPeriods,
      and(
        eq(membershipPeriods.organizationId, payments.organizationId),
        eq(membershipPeriods.id, payments.membershipPeriodId),
      ),
    )
    .leftJoin(
      sites,
      and(
        eq(sites.organizationId, membershipPeriods.organizationId),
        eq(sites.id, membershipPeriods.siteId),
      ),
    )
    .leftJoin(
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
    .leftJoin(
      customers,
      and(
        eq(customers.organizationId, payments.organizationId),
        payingMember(sql`${payments}.customer_id`),
      ),
    )
    .leftJoinLateral(collector, sql`true`)
    .where(and(
      eq(payments.organizationId, scope.organizationId),
      eq(payments.id, id),
      or(customerPredicate(scope, membershipPeriods), collectedPredicate(scope)),
    ))
    .limit(1);
}

type PeriodRow = {
  period: typeof membershipPeriods.$inferSelect;
  state: PaymentState;
  paymentId: string | null;
  timezone: string;
  localDate: string;
  insuranceDue?: boolean;
};
type PaymentRow = {
  payment: typeof payments.$inferSelect;
  collectionSiteId?: string | null;
  memberId: string | null;
  membershipId: string | null;
  memberCode: number | null;
  state: PaymentState | null;
  reversal: typeof paymentReversals.$inferSelect | null;
  correction?: ListedCorrection | null;
  insuranceAmountMinor?: string | null;
  fees?: PaidFee[] | null;
  receiptNumber?: string | null;
  recordedByEmail: string | null;
  recordedByName: string | null;
  recordedByRole: 'owner' | 'manager' | null;
  recordedByMembershipId: string | null;
};

function periodResource(row: PeriodRow) {
  const { customerId, priceMinor, createdAt, offerId, offerName, normalPriceMinor, ...fields } = row.period;
  return {
    ...fields,
    memberId: customerId,
    priceMinor: priceMinor.toString(),
    createdAt: createdAt.toISOString(),
    state: row.state,
    paymentId: row.paymentId,
    timezone: row.timezone,
    localDate: row.localDate,
    ...(row.insuranceDue ? { insuranceDue: true } : {}),
    ...(offerId && offerName && normalPriceMinor ? { offer: { name: offerName, originalMinor: normalPriceMinor.toString() } } : {}),
  };
}

async function paymentResources(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  rows: PaymentRow[],
  limit: number,
  budget?: IdentityReadBudget,
) {
  const outsideSites = (row: PaymentRow) => row.memberId === null || row.collectionSiteId === null;
  const hidden = scope.role === 'owner' ? [] : rows.slice(0, limit)
    .filter((row) => outsideSites(row) || row.receiptNumber === null)
    .map((row) => row.payment.id);
  if (hidden.length === 0) return rows.map((row) => paymentResource(row, null));
  await reserveReadStatement(tx, budget);
  const receipts = await runObservedDatabaseTransaction('payment_receipt_details', async () =>
    readReceiptDetails(tx, scope.organizationId, hidden),
  );
  return rows.map((row) => {
    const saved = receipts.get(row.payment.id);
    if (!saved) return paymentResource(row, null);
    const { receiptNumber, ...details } = saved;
    return paymentResource({ ...row, receiptNumber: row.receiptNumber ?? receiptNumber ?? null }, outsideSites(row) ? details : null);
  });
}

async function listedPayments(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  rows: PaymentRow[],
  limit: number,
  budget?: IdentityReadBudget,
) {
  const resources = await paymentResources(tx, scope, rows, limit, budget);
  return resources.map((resource, index) => ({ ...resource, correction: rows[index]?.correction ?? null }));
}

function paymentResource(row: PaymentRow, receiptDetails: ReceiptDetails | null) {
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
    siteId: row.payment.collectedSiteId,
    memberId: row.memberId,
    membershipId: row.membershipId,
    memberCode: row.memberCode?.toString() ?? receiptDetails?.memberCode ?? null,
    periodState: row.state,
    ...(row.insuranceAmountMinor ? { insuranceAmountMinor: row.insuranceAmountMinor } : {}),
    ...(row.fees?.length ? { fees: row.fees } : {}),
    ...(row.receiptNumber ? { receiptNumber: row.receiptNumber } : {}),
    receiptDetails,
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
  return periodResource(await periodRow(tx, scope, id, false));
}

async function periodRow(tx: DatabaseTransaction, scope: CustomerScope, id: string, includePlan: boolean) {
  const [row] = await periodRows(tx, scope, {
    limit: 1,
    offset: 0,
    periodId: id,
  }, includePlan).limit(1);
  if (!row) throw new CustomerDomainError('NOT_FOUND');
  return row;
}

export async function readPayablePeriod(tx: DatabaseTransaction, scope: CustomerScope, id: string) {
  const row = await periodRow(tx, scope, id, true);
  const period = periodResource(row);
  const payable = period.state === 'unpaid' || period.state === 'overdue';
  return { period, feeDecision: row.feeDecision, quote: payable ? periodQuote(period, row.plan ?? null) : null };
}

function paidPrices(priceChange: PaidPrices | null | undefined): { priceChange?: PaidPrices } {
  return priceChange ? { priceChange } : {};
}

export async function readPayment(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
  budget?: IdentityReadBudget,
) {
  const rows = await paymentRow(tx, scope, id);
  const [payment] = await paymentResources(tx, scope, rows, 1, budget);
  if (!payment) throw new CustomerDomainError('NOT_FOUND');
  return {
    ...payment,
    ...(rows[0]?.lateCash ? { lateCash: true } : {}),
    ...(rows[0]?.receiptSnapshot ? { receiptSnapshot: rows[0].receiptSnapshot } : {}),
    ...paidPrices(rows[0]?.priceChange),
    ...(rows[0]?.offer ? { offer: rows[0].offer } : {}),
    cashReturn: cashReturnResource(rows[0]?.cashReturn),
    replacesPaymentId: rows[0]?.replacesPaymentId ?? null,
    replacedByPaymentId: rows[0]?.replacedByPaymentId ?? null,
  };
}

async function hiddenCollectionSite(tx: DatabaseTransaction, organizationId: string, paymentId: string) {
  const receipt = (await readReceiptDetails(tx, organizationId, [paymentId])).get(paymentId);
  return receipt ? { name: receipt.siteName, timezone: receipt.timezone } : undefined;
}

export const cashSummaryPermission = {
  resource: 'payments-summary',
  permission: 'payments.summary.read',
} as const;

type SummaryGrain = {
  siteId: string;
  siteName: string;
  authUserId: string;
  displayName: string | null;
  email: string | null;
  role: 'owner' | 'manager' | null;
  deactivated: boolean;
  collectorFound: boolean;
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
  signedNetAmountMinor?: string;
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
    netAmountMinor: bucket.net < 0n ? '0' : bucket.net.toString(),
    ...(bucket.net < 0n ? { signedNetAmountMinor: bucket.net.toString() } : {}),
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

type CollectorSummaryEntry =
  | {
      kind: 'staff';
      collectorId: string;
      displayName: string | null;
      email: string | null;
      role: 'owner' | 'manager' | null;
      deactivated: boolean;
      today: SummaryBucket;
      week: SummaryBucket;
      month: SummaryBucket;
    }
  | {
      kind: 'unknown';
      collectorId: string;
      today: SummaryBucket;
      week: SummaryBucket;
      month: SummaryBucket;
    }
  | {
      kind: 'viewer';
      today: SummaryBucket;
      week: SummaryBucket;
      month: SummaryBucket;
    }
  | {
      kind: 'others';
      today: SummaryBucket;
      week: SummaryBucket;
      month: SummaryBucket;
    };

function collectorSortKey(entry: {
  displayName: string | null;
  email: string | null;
  role: 'owner' | 'manager' | null;
  collectorFound: boolean;
}): string {
  const name = entry.displayName?.trim();
  if (name) return name.toLowerCase();
  const email = entry.email?.trim();
  if (email) return email.toLowerCase();
  if (entry.collectorFound) {
    if (entry.role === 'owner') return 'owner';
    if (entry.role === 'manager') return 'manager';
    return 'staff';
  }
  return '~';
}

function summarize(rows: SummaryGrain[], scope: CustomerScope) {
  const organization = emptySummary();
  const siteEntries = new Map<string, { siteId: string; siteName: string; summary: MutableSummary }>();
  const isOwner = scope.role === 'owner';
  const assistantEntries = new Map<
    string,
    {
      authUserId: string;
      displayName: string | null;
      email: string | null;
      role: 'owner' | 'manager' | null;
      deactivated: boolean;
      collectorFound: boolean;
      summary: MutableSummary;
    }
  >();
  const viewerSummary = emptySummary();
  const othersSummary = emptySummary();

  for (const grain of rows) {
    const targets: MutableSummary[] = [organization];
    let site = siteEntries.get(grain.siteId);
    if (site === undefined) {
      site = { siteId: grain.siteId, siteName: grain.siteName, summary: emptySummary() };
      siteEntries.set(grain.siteId, site);
    }
    targets.push(site.summary);
    if (isOwner) {
      let assistant = assistantEntries.get(grain.authUserId);
      if (assistant === undefined) {
        assistant = {
          authUserId: grain.authUserId,
          displayName: grain.displayName ?? null,
          email: grain.email ?? null,
          role: grain.role ?? null,
          deactivated: Boolean(grain.deactivated),
          collectorFound: Boolean(grain.collectorFound),
          summary: emptySummary(),
        };
        assistantEntries.set(grain.authUserId, assistant);
      }
      targets.push(assistant.summary);
    } else if (grain.authUserId === scope.authUserId) {
      targets.push(viewerSummary);
    } else {
      targets.push(othersSummary);
    }
    for (const target of targets) {
      addTo(target.today, grain, 'today');
      addTo(target.week, grain, 'week');
      addTo(target.month, grain, 'month');
    }
  }

  const collectors: CollectorSummaryEntry[] = isOwner
    ? [...assistantEntries.values()]
        .sort(
          (left, right) =>
            compareStrings(collectorSortKey(left), collectorSortKey(right)) ||
            compareStrings(left.email ?? '~', right.email ?? '~') ||
            compareStrings(left.authUserId, right.authUserId),
        )
        .map((entry): CollectorSummaryEntry =>
          entry.collectorFound
            ? {
                kind: 'staff',
                collectorId: entry.authUserId,
                displayName: entry.displayName,
                email: entry.email,
                role: entry.role,
                deactivated: entry.deactivated,
                ...serializeSummary(entry.summary),
              }
            : {
                kind: 'unknown',
                collectorId: entry.authUserId,
                ...serializeSummary(entry.summary),
              },
        )
    : [
        { kind: 'viewer', ...serializeSummary(viewerSummary) },
        { kind: 'others', ...serializeSummary(othersSummary) },
      ];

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
    collectors,
    assistants: isOwner
      ? [...assistantEntries.values()]
          .sort(
            (left, right) =>
              compareStrings(left.email ?? '~', right.email ?? '~') ||
              compareStrings(left.authUserId, right.authUserId),
          )
          .map((entry) => ({
            authUserId: entry.authUserId,
            email: entry.email,
            ...serializeSummary(entry.summary),
          }))
      : [],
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
    count(*) FILTER (WHERE NOT events.reversed AND NOT events.same_day AND ${since}) AS ${sql.identifier(`${column}Count`)},
    COALESCE(sum(CASE WHEN events.reversed THEN -events.amount ELSE events.amount END)
      FILTER (WHERE NOT events.same_day AND ${since}), 0) AS ${sql.identifier(`${column}Net`)},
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
        reversed.reversed_at AS other_time, false AS reversed, recent_payments.amount
      FROM recent_payments
      LEFT JOIN reversed ON reversed.payment_id = recent_payments.id
      UNION ALL
      SELECT recent_payments.site_id, recent_payments.collector, reversed.reversed_at,
        recent_payments.received_at, true, recent_payments.amount
      FROM recent_payments
      JOIN reversed ON reversed.payment_id = recent_payments.id
      WHERE reversed.reversed_at >= (SELECT window_start.since FROM window_start)
      UNION ALL
      SELECT ${payments.collectedSiteId}, ${payments.recordedByAuthUserId}, reversed.reversed_at,
        ${payments.receivedAt}, true, ${payments.amountMinor}
      FROM ${payments}
      JOIN reversed ON reversed.payment_id = ${payments.id}
      WHERE ${visible}
        AND reversed.reversed_at >= (SELECT window_start.since FROM window_start)
        AND ${lateReversalSource}
    ), events AS (
      SELECT recent.site_id, recent.collector, recent.reversed, recent.amount,
        (recent.event_time AT TIME ZONE site_clock.timezone)::date AS event_day,
        COALESCE((recent.event_time AT TIME ZONE site_clock.timezone)::date
          = (recent.other_time AT TIME ZONE site_clock.timezone)::date, false) AS same_day,
        site_clock.local_now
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
      ${scope.role === 'owner'
        ? sql`collector_member.display_name AS "displayName",
      collector_member.contact_email AS email,
      collector_member.role AS role,
      COALESCE(collector_member.deactivated, false) AS deactivated,
      COALESCE(collector_member.matched, false) AS "collectorFound"`
        : sql`NULL::text AS "displayName",
      NULL::text AS email,
      NULL::text AS role,
      false AS deactivated,
      false AS "collectorFound"`},
      ${periodSums('today')}, ${periodSums('week')}, ${periodSums('month')}
    FROM totals
    JOIN site_clock ON site_clock.site_id = totals.site_id
    ${scope.role === 'owner'
      ? sql`LEFT JOIN LATERAL (
      SELECT
        ${staffMemberships.displayName} AS display_name,
        ${staffMemberships.contactEmail} AS contact_email,
        ${staffMemberships.role} AS role,
        (${staffMemberships.revokedAt} IS NOT NULL) AS deactivated,
        true AS matched
      FROM ${staffMemberships}
      WHERE ${staffMemberships.organizationId} = ${scope.organizationId}
        AND ${staffMemberships.authUserId} = totals.collector
      ORDER BY (${staffMemberships.revokedAt} IS NULL) DESC,
        ${staffMemberships.createdAt} DESC,
        ${staffMemberships.id} DESC
      LIMIT 1
    ) collector_member ON true
    GROUP BY totals.site_id, site_clock.name, totals.collector,
      collector_member.display_name, collector_member.contact_email,
      collector_member.role, collector_member.deactivated, collector_member.matched`
      : sql`GROUP BY totals.site_id, site_clock.name, totals.collector`}
  `);
}

type DashboardCashProjectionRow = {
  allReady: boolean;
  siteId: string | null;
  siteName: string | null;
  authUserId: string | null;
  displayName?: string | null;
  email: string | null;
  role?: 'owner' | 'manager' | null;
  deactivated?: boolean | null;
  collectorFound?: boolean | null;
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
    displayName: row.displayName ?? null,
    email: row.email,
    role: row.role ?? null,
    deactivated: row.deactivated === true,
    collectorFound: row.collectorFound === true,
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
        COALESCE(sum(daily.net_count + daily.cancelled_later_count) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_count,
        COALESCE(sum(daily.net_amount_minor + daily.cancelled_later_amount_minor - daily.prior_reversed_amount_minor)
          FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_net,
        COALESCE(sum(daily.reversed_count) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_reversed_count,
        COALESCE(sum(daily.reversed_amount_minor) FILTER (WHERE daily.event_day >= site_clock.day_start), 0)::text AS today_reversed_amount,
        COALESCE(sum(daily.net_count + daily.cancelled_later_count) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_count,
        COALESCE(sum(daily.net_amount_minor + daily.cancelled_later_amount_minor - daily.prior_reversed_amount_minor)
          FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_net,
        COALESCE(sum(daily.reversed_count) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_reversed_count,
        COALESCE(sum(daily.reversed_amount_minor) FILTER (WHERE daily.event_day >= site_clock.week_start), 0)::text AS week_reversed_amount,
        COALESCE(sum(daily.net_count + daily.cancelled_later_count) FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_count,
        COALESCE(sum(daily.net_amount_minor + daily.cancelled_later_amount_minor - daily.prior_reversed_amount_minor)
          FILTER (WHERE daily.event_day >= site_clock.month_start), 0)::text AS month_net,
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
      ${scope.role === 'owner'
        ? sql`collector_member.display_name AS "displayName",
      collector_member.contact_email AS email,
      collector_member.role AS role,
      COALESCE(collector_member.deactivated, false) AS deactivated,
      COALESCE(collector_member.matched, false) AS "collectorFound"`
        : sql`NULL::text AS "displayName",
      NULL::text AS email,
      NULL::text AS role,
      false AS deactivated,
      false AS "collectorFound"`},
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
    ${scope.role === 'owner'
      ? sql`LEFT JOIN LATERAL (
      SELECT
        ${staffMemberships.displayName} AS display_name,
        ${staffMemberships.contactEmail} AS contact_email,
        ${staffMemberships.role} AS role,
        (${staffMemberships.revokedAt} IS NOT NULL) AS deactivated,
        true AS matched
      FROM ${staffMemberships}
      WHERE ${staffMemberships.organizationId} = ${scope.organizationId}
        AND ${staffMemberships.authUserId} = collector_totals.collector
      ORDER BY (${staffMemberships.revokedAt} IS NULL) DESC,
        ${staffMemberships.createdAt} DESC,
        ${staffMemberships.id} DESC
      LIMIT 1
    ) collector_member ON true`
      : sql``}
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

/**
 * Financial reads for legacy Owner/Manager staff and, since GYM-93, for custom
 * roles holding the exact action permission of the route.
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
    budget?: IdentityReadBudget,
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
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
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
          const rows = await listedPayments(tx, scope, pageRows, query.limit, budget);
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
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async summary(user: AuthenticatedUser, organizationId: string) {
    return this.summaryForRequest(user, () => organizationHeader(organizationId));
  }

  async summaryForRequest(
    user: AuthenticatedUser,
    input: () => string,
    budget?: IdentityReadBudget,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const organizationId = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, cashSummaryPermission, false, this.rbacRollout);
        return this.readDashboardCashSummary(tx, scope, () => reserveReadStatement(tx, budget));
      }, budget, undefined, 'heavy');
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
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
    sectionTimeoutMs?: number,
  ) {
    if (scope.role === 'owner') {
      await runObservedDatabaseTransaction('staff_admin_scope_bind', async () =>
        bindStaffAdminScope(tx, scope, sectionTimeoutMs),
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
    return summarize(projection.rows, scope);
  }

  private async readLegacySummary(tx: DatabaseTransaction, scope: CustomerScope) {
    const rows = await runObservedDatabaseTransaction('payments_summary_rows', async () =>
      summaryRows(tx, scope),
    );
    return summarize(rows, scope);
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
    budget?: IdentityReadBudget,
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
        if (!checkout) return readPeriod(tx, scope, id);
        const { period: current, quote } = await readPayablePeriod(tx, scope, id);
        if (!current.paymentId || !isCustomerPermissionEffective(scope,
          { resource: 'memberships', permission: 'payments.read' }, this.rbacRollout)) {
          return { period: current, receipt: null, quote };
        }
        const paymentId = current.paymentId;
        let period = current;
        const [original] = await tx.execute<{
          beforeStartsOn: string;
          beforeEndsOnExclusive: string;
          beforeDueDate: string;
        }>(sql`
          SELECT ep.before_starts_on::text AS "beforeStartsOn",
            ep.before_ends_on_exclusive::text AS "beforeEndsOnExclusive",
            ep.before_due_date::text AS "beforeDueDate"
          FROM app.site_closure_extension_periods ep
          JOIN app.site_closure_extensions e
            ON e.organization_id = ep.organization_id AND e.id = ep.extension_id
          WHERE ep.organization_id = ${scope.organizationId}
            AND ep.period_id = ${id}
          ORDER BY e.created_at, e.id
          LIMIT 1
        `);
        if (original) {
          period = {
            ...period,
            startsOn: original.beforeStartsOn,
            endsOnExclusive: original.beforeEndsOnExclusive,
            dueDate: original.beforeDueDate,
          };
        }
        const [receipt] = await tx.transaction(async (section) => {
          await section.execute(sql`SET LOCAL statement_timeout = '2s'`);
          const [payment] = await section.select({
            id: payments.id, amount: payments.amountMinor, receivedAt: payments.receivedAt,
            reversalId: paymentReversals.id, collectedSiteId: payments.collectedSiteId,
            siteName: sites.name, timezone: sites.timezone, priceChange: paidPricesColumn(),
            insuranceAmountMinor: insuranceAmountColumn(payments.id, payments.organizationId),
            fees: paidFeesColumn(payments.id, payments.organizationId),
            snapshot: receiptSnapshotColumn(payments.organizationId,payments.id),
          }).from(payments)
            .leftJoin(sites, and(eq(sites.organizationId, payments.organizationId), eq(sites.id, payments.collectedSiteId)))
            .leftJoin(paymentReversals, and(eq(paymentReversals.organizationId, payments.organizationId),
              eq(paymentReversals.paymentId, payments.id)))
            .where(and(eq(payments.organizationId, organizationId), eq(payments.membershipPeriodId, id),
              eq(payments.id, paymentId)));
          if (!payment) return [];
          const site = payment.siteName !== null && payment.timezone !== null
            ? { name: payment.siteName, timezone: payment.timezone }
            : await hiddenCollectionSite(section, organizationId, payment.id);
          return site ? [{ payment, site: { id: payment.collectedSiteId, ...site } }] : [];
        }).catch((error: unknown) => {
          if (!isRecoverableReceiptTimeout(error)) throw error;
          return [];
        });
        return { period, receipt: receipt ? {
          id: receipt.payment.id, amountMinor: receipt.payment.amount.toString(),
          receivedAt: receipt.payment.receivedAt.toISOString(), reversed: receipt.payment.reversalId !== null,
          site: receipt.site,
          ...paidPrices(receipt.payment.priceChange),
          ...(receipt.payment.insuranceAmountMinor ? { insuranceAmountMinor: receipt.payment.insuranceAmountMinor } : {}),
          ...(receipt.payment.fees?.length ? { fees: receipt.payment.fees } : {}),
          ...receiptSnapshotFields(receipt.payment.snapshot),
          ...(receipt.payment.snapshot ? { receiptSnapshot: receipt.payment.snapshot } : {}),
          ...(period.offer ? { offer: period.offer } : {}),
        } : null, quote };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async payment(user: AuthenticatedUser, organizationId: string, id: string) {
    return this.paymentForRequest(user, () => ({ organizationId: organizationHeader(organizationId), id: uuid(id) }));
  }

  async correctionForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string },
    budget?: IdentityReadBudget,
  ): Promise<{ payment: Awaited<ReturnType<typeof readPayment>> } & PaymentCorrection> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        await bindStaffAdminScope(tx, scope);
        const payment = await readPayment(tx, scope, id, budget);
        await reserveReadStatement(tx, budget);
        return { payment, ...await readCorrection(tx, scope, user.id, payment) };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async paymentForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string },
    budget?: IdentityReadBudget,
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
        return readPayment(tx, scope, id, budget);
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }
}
