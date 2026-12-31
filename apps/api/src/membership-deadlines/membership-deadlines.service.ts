import { lastMemberAnswer, memberAnswerPriority, type LastMemberAnswer } from '../members/member-answer-projection.js';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lt, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, memberCodeSql, memberNumberSql, type Pagination } from '../customer-domain/index.js';
import { assertCustomerCoGrant, assertCustomerPermission, customerPredicate, isCustomerPermissionEffective, readCustomerScope, resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { customers, membershipPeriods, membershipPlans, memberships, periodSettlements, sites } from '../database/schema/index.js';
import { confirmReminder, type Reminder } from '../member-reminders/member-reminders.js';
import { memberArchived, outsideArchives } from '../members/member-archive.js';
import { periodState } from '../payments/financial-read.service.js';
import { showsUnpaidPeriods, type DeadlineFilters } from './deadline-views.js';
import { deadlinesCsvChunks, type CsvRow } from './deadlines-csv.js';
import { decideMessageCheck, type MessageCheck, type MessageCheckAnswer, type MessageSubject } from './message-check.js';
import {
  REMINDER_QUEUE_MAX_ROWS,
  reminderPeople,
  skipReason,
  type ReminderQueue,
  type ReminderState,
  type ReminderSubject,
} from './reminder-queue.js';
import type { PaymentState } from '../payments/validation.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

export type DeadlineRow = {
  membershipId: string;
  periodId: string | null;
  name: string;
  firstName: string;
  memberNumber: string;
  memberCode: string;
  phone: string | null;
  site: string;
  plan: string | null;
  planId: string;
  date: string;
  paymentState: Exclude<PaymentState, 'cancelled'> | 'review';
  imported: boolean;
  memberId: string;
  siteId: string;
  amountMinor: string | null;
  daysPast?: number;
  ended?: boolean;
  lastAnswer?: LastMemberAnswer | null;
};

export type DeadlinePreviewPage = {
  items: DeadlineRow[];
  hasMore: boolean;
  unpaidTotal?: DeadlineTotal;
};

type DeadlineTotal = { count: number; amountMinor: string };

type SuccessorRule = 'any' | 'later' | 'renewal';

const successorEnds = {
  any: () => sql``,
  later: () => sql`AND successor.end_date > ${memberships.endDate}`,
  renewal: () => sql`AND (${memberships.status} = 'expired' OR successor.end_date > ${memberships.endDate})`,
} as const satisfies Record<SuccessorRule, () => SQL>;

function successorRule(view: DeadlineFilters['view']): SuccessorRule {
  if (view === 'expired') return 'any';
  return view === 'renewal' ? 'renewal' : 'later';
}

function membershipEnded() {
  return sql<boolean>`(${memberships.status} = 'expired' OR ${memberships.endDate} < (now() AT TIME ZONE ${sites.timezone})::date)`;
}

function activeSuccessor(rule: SuccessorRule) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  return sql<boolean>`EXISTS (
      SELECT 1 FROM app.memberships successor
      WHERE successor.organization_id = ${memberships.organizationId}
        AND successor.site_id = ${memberships.siteId}
        AND successor.customer_id = ${memberships.customerId}
        AND successor.id <> ${memberships.id}
        AND successor.status = 'active'
        AND successor.end_date >= ${today}
        ${successorEnds[rule]()}
    )`;
}

function expiredWithoutSuccessor() {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  return and(
    sql`${memberships.status} IN ('active', 'expired')`,
    sql`(${memberships.status} = 'expired' OR (${memberships.status} = 'active' AND ${memberships.endDate} < ${today}))`,
    sql`NOT ${activeSuccessor('any')}`,
  );
}

function latestEnded() {
  return and(
    expiredWithoutSuccessor(),
    sql`NOT EXISTS (
      SELECT 1 FROM app.memberships newer
      WHERE newer.organization_id = ${memberships.organizationId}
        AND newer.site_id = ${memberships.siteId}
        AND newer.customer_id = ${memberships.customerId}
        AND newer.status IN ('active', 'expired')
        AND (newer.end_date, newer.id) > (${memberships.endDate}, ${memberships.id})
    )`,
  );
}

function endingSoon() {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const utcDay = sql`(now() AT TIME ZONE 'UTC')::date`;
  return and(
    sql`${memberships.endDate} BETWEEN ${utcDay} AND ${utcDay} + 8`,
    gt(memberships.endDate, today), lte(memberships.endDate, sql`${today} + 7`),
  );
}

function toRenew(ends: DeadlineFilters['ends']) {
  if (ends === 'ended') return latestEnded();
  const endsToday = sql`${memberships.endDate} = (now() AT TIME ZONE ${sites.timezone})::date`;
  const days = { today: endsToday, soon: endingSoon() };
  const running = and(
    eq(memberships.status, 'active'),
    ends ? days[ends] : or(days.today, days.soon),
    sql`NOT ${activeSuccessor('renewal')}`,
  );
  return ends ? running : or(running, latestEnded());
}

function lateBy(range: DeadlineFilters['late']) {
  if (!range) return undefined;
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const ranges = {
    '1-7': sql`${membershipPeriods.dueDate} BETWEEN ${today} - 7 AND ${today} - 1`,
    '8-30': sql`${membershipPeriods.dueDate} BETWEEN ${today} - 30 AND ${today} - 8`,
    'over-30': sql`${membershipPeriods.dueDate} < ${today} - 30`,
  } as const satisfies Record<typeof range, SQL>;
  return ranges[range];
}

function deadlineEligibility(filters: DeadlineFilters) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const unsettled = and(eq(membershipPeriods.status, 'expected'), isNull(periodSettlements.membershipPeriodId));
  switch (filters.view) {
    case 'today':
      return and(eq(memberships.status, 'active'), eq(memberships.endDate, today));
    case 'upcoming':
      return and(eq(memberships.status, 'active'), endingSoon());
    case 'overdue':
      return and(unsettled, lt(membershipPeriods.dueDate, today));
    case 'expired':
      return expiredWithoutSuccessor();
    case 'unpaid':
      return and(unsettled, lateBy(filters.late));
    case 'renewal':
      return toRenew(filters.ends);
  }
}

type RowOptions = {
  only?: { membershipId: string; periodId: string | null };
  totals?: boolean;
};

function deadlineRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  filters: DeadlineFilters,
  rbacRollout: RbacRolloutState,
  { only, totals = false }: RowOptions = {},
) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const byPeriod = showsUnpaidPeriods(filters.view);
  const latestFirst = filters.view === 'expired' || (filters.view === 'renewal' && filters.ends !== 'soon');
  const date = byPeriod ? membershipPeriods.dueDate : memberships.endDate;
  const planEffective = isCustomerPermissionEffective(
    scope,
    { resource: 'membership-plans', permission: 'plans.read' },
    rbacRollout,
  );
  const periodEffective = isCustomerPermissionEffective(
    scope,
    { resource: 'memberships', permission: 'periods.read' },
    rbacRollout,
  );

  return tx.select({
    membershipId: memberships.id,
    periodId: membershipPeriods.id,
    name: customers.fullName,
    firstName: sql<string>`COALESCE(${customers.firstName}, ${customers.fullName})`,
    memberNumber: memberNumberSql,
    memberCode: memberCodeSql,
    phone: customers.phone,
    site: sites.name,
    plan: membershipPlans.name,
    planId: memberships.membershipPlanId,
    date: sql<string>`${date}::text`,
    paymentState: sql<DeadlineRow['paymentState']>`CASE WHEN ${membershipPeriods.id} IS NULL THEN 'review' ELSE ${periodState()} END`,
    imported: memberships.importedFromFile,
    memberId: memberships.customerId,
    siteId: memberships.siteId,
    amountMinor: sql<string | null>`CASE WHEN ${membershipPeriods.status} = 'expected' AND ${periodSettlements.id} IS NULL THEN ${membershipPeriods.priceMinor}::text END`,
    ...(filters.view === 'unpaid' || filters.view === 'renewal' ? {
      daysPast: sql<number>`(${today} - ${date})`.as('days_past'),
      ended: membershipEnded().as('ended'),
    } : {}),
    ...(totals ? {
      totalCount: sql<number>`(count(*) OVER ())::int`.as('total_count'),
      totalMinor: sql<string>`(sum(${membershipPeriods.priceMinor}) OVER ())::text`.as('total_minor'),
    } : {}),
    ...((filters.view === 'unpaid' || filters.view === 'renewal') ? { lastAnswer: lastMemberAnswer() } : {}),
  })
    .from(memberships)
    .innerJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId)))
    .innerJoin(customers, and(
      eq(customers.organizationId, memberships.organizationId),
      eq(customers.siteId, memberships.siteId),
      eq(customers.id, memberships.customerId),
    ))
    .leftJoin(membershipPlans, planEffective
      ? and(eq(membershipPlans.organizationId, memberships.organizationId), eq(membershipPlans.id, memberships.membershipPlanId))
      : sql`false`)
    .leftJoin(membershipPeriods, periodEffective
      ? and(
        eq(membershipPeriods.organizationId, memberships.organizationId),
        eq(membershipPeriods.membershipId, memberships.id),
        byPeriod ? eq(membershipPeriods.status, 'expected') : and(
          ne(membershipPeriods.status, 'cancelled'),
          lte(membershipPeriods.startsOn, memberships.endDate),
          gt(membershipPeriods.endsOnExclusive, memberships.endDate),
        ),
      )
      : sql`false`)
    .leftJoin(periodSettlements, and(
      eq(periodSettlements.organizationId, membershipPeriods.organizationId),
      eq(periodSettlements.membershipPeriodId, membershipPeriods.id),
    ))
    .where(and(
      customerPredicate(scope, memberships),
      memberArchived(false),
      filters.siteId ? eq(memberships.siteId, filters.siteId) : undefined,
      only ? eq(memberships.id, only.membershipId) : undefined,
      only?.periodId ? eq(membershipPeriods.id, only.periodId) : undefined,
      deadlineEligibility(filters),
    ))
    .orderBy(
      ...(filters.view === 'unpaid' ? [asc(memberAnswerPriority())] : []),
      latestFirst ? desc(date) : asc(date),
      latestFirst ? desc(memberships.id) : asc(memberships.id),
      asc(membershipPeriods.id),
    )
    .$dynamic();
}

function messageCheckRow(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  id: string,
  check: MessageSubject,
  readPeriods: boolean,
  successor: SuccessorRule = 'later',
) {
  const membershipEnd = check.purpose === 'reminder' && check.dateKind === 'membership-end';
  const wantedPeriod = check.purpose === 'closure'
    ? undefined
    : check.purpose === 'receipt'
      ? check.paymentId === null ? eq(membershipPeriods.status, 'exempt') : undefined
      : check.dateKind === 'payment-due' && check.periodId !== null
        ? eq(membershipPeriods.id, check.periodId)
        : and(
          ne(membershipPeriods.status, 'cancelled'),
          lte(membershipPeriods.startsOn, memberships.endDate),
          gt(membershipPeriods.endsOnExclusive, memberships.endDate),
        );
  return tx.select({
    siteId: memberships.siteId,
    phone: customers.phone,
    membershipStatus: memberships.status,
    startDate: memberships.startDate,
    endDate: memberships.endDate,
    ended: membershipEnded(),
    hasSuccessor: membershipEnd
      ? activeSuccessor(successor)
      : sql<boolean>`false`,
    periodStatus: membershipPeriods.status,
    dueDate: membershipPeriods.dueDate,
    priceMinor: membershipPeriods.priceMinor,
    settlementId: periodSettlements.id,
  })
    .from(memberships)
    .innerJoin(sites, and(eq(sites.organizationId, memberships.organizationId), eq(sites.id, memberships.siteId)))
    .innerJoin(customers, and(
      eq(customers.organizationId, memberships.organizationId),
      eq(customers.siteId, memberships.siteId),
      eq(customers.id, memberships.customerId),
    ))
    .leftJoin(membershipPeriods, readPeriods
      ? and(
        eq(membershipPeriods.organizationId, memberships.organizationId),
        eq(membershipPeriods.membershipId, memberships.id),
        wantedPeriod,
      )
      : sql`false`)
    .leftJoin(periodSettlements, and(
      eq(periodSettlements.organizationId, membershipPeriods.organizationId),
      eq(periodSettlements.membershipPeriodId, membershipPeriods.id),
      check.purpose === 'receipt' && check.paymentId !== null ? eq(periodSettlements.paymentId, check.paymentId) : undefined,
    ))
    .where(and(customerPredicate(scope, memberships), eq(memberships.id, id),
      check.purpose === 'reminder' || check.purpose === 'closure' ? memberArchived(false) : undefined))
    .orderBy(sql`${periodSettlements.id} IS NULL`, asc(membershipPeriods.startsOn), asc(membershipPeriods.id))
    .limit(1);
}

type PreviewView = 'upcoming' | 'expired' | 'overdue';
type PreviewFilters = { view: PreviewView; siteId?: string };

function membershipPageRows(scope: CustomerScope, filters: PreviewFilters, periodEffective: boolean, page: Pagination) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const utcDay = sql`(now() AT TIME ZONE 'UTC')::date`;
  const expired = filters.view === 'expired';
  const direction = expired ? sql`DESC` : sql`ASC`;
  const eligibility = expired
    ? expiredWithoutSuccessor()
    : and(
      eq(memberships.status, 'active'),
      sql`${memberships.endDate} BETWEEN ${utcDay} AND ${utcDay} + 8`,
      gt(memberships.endDate, today),
      lte(memberships.endDate, sql`${today} + 7`),
    );
  const periodJoin = and(
    eq(membershipPeriods.organizationId, memberships.organizationId),
    eq(membershipPeriods.membershipId, memberships.id),
    ne(membershipPeriods.status, 'cancelled'),
    lte(membershipPeriods.startsOn, memberships.endDate),
    gt(membershipPeriods.endsOnExclusive, memberships.endDate),
  );
  const pagePeriodColumns = periodEffective
    ? sql`,
        ${membershipPeriods.id} AS period_id,
        ${membershipPeriods.status} AS period_status,
        ${membershipPeriods.dueDate} AS period_due_date,
        ${membershipPeriods.priceMinor} AS period_price_minor`
    : sql``;
  const pagePeriodJoin = periodEffective
    ? sql`
      LEFT JOIN app.membership_periods ON ${periodJoin}`
    : sql``;
  const pagePeriodOrder = periodEffective ? sql`, ${membershipPeriods.id} ASC` : sql``;

  return sql`
      SELECT
        ${memberships.id} AS membership_id,
        ${memberships.organizationId} AS organization_id,
        ${memberships.siteId} AS site_id,
        ${memberships.customerId} AS customer_id,
        ${memberships.membershipPlanId} AS membership_plan_id,
        ${memberships.endDate} AS date,
        ${memberships.importedFromFile} AS imported,
        ${sites.name} AS site_name,
        ${sites.timezone} AS site_timezone${pagePeriodColumns}
      FROM app.memberships
      JOIN app.sites ON ${sites.organizationId} = ${memberships.organizationId}
        AND ${sites.id} = ${memberships.siteId}${pagePeriodJoin}
      WHERE ${and(
        customerPredicate(scope, memberships),
        outsideArchives(scope, memberships.customerId),
        filters.siteId ? eq(memberships.siteId, filters.siteId) : undefined,
        eligibility,
      )}
      ORDER BY ${memberships.endDate} ${direction}, ${memberships.id} ${direction}${pagePeriodOrder}
      LIMIT ${page.limit + 1} OFFSET ${page.offset}
    `;
}

function overduePageTables(scope: CustomerScope, filters: PreviewFilters, page: Pagination) {
  return sql`settled AS MATERIALIZED (
      SELECT ${periodSettlements.membershipPeriodId} AS period_id
      FROM app.period_settlements
      WHERE ${eq(periodSettlements.organizationId, scope.organizationId)}
    ), unsettled AS MATERIALIZED (
      SELECT
        ${membershipPeriods.id} AS period_id,
        ${membershipPeriods.organizationId} AS organization_id,
        ${membershipPeriods.siteId} AS site_id,
        ${membershipPeriods.membershipId} AS membership_id,
        ${membershipPeriods.status} AS period_status,
        ${membershipPeriods.dueDate} AS due_date,
        ${membershipPeriods.priceMinor} AS price_minor
      FROM app.membership_periods
      LEFT JOIN settled ON settled.period_id = ${membershipPeriods.id}
      WHERE ${and(
        customerPredicate(scope, membershipPeriods),
        outsideArchives(scope, membershipPeriods.customerId),
        filters.siteId ? eq(membershipPeriods.siteId, filters.siteId) : undefined,
        eq(membershipPeriods.status, 'expected'),
        sql`${membershipPeriods.dueDate} <= (now() AT TIME ZONE 'UTC')::date`,
        sql`settled.period_id IS NULL`,
      )}
    ), late AS MATERIALIZED (
      SELECT unsettled.*, ${sites.name} AS site_name, ${sites.timezone} AS site_timezone
      FROM unsettled
      JOIN app.sites ON ${sites.organizationId} = unsettled.organization_id AND ${sites.id} = unsettled.site_id
      WHERE unsettled.due_date < (now() AT TIME ZONE ${sites.timezone})::date
      ORDER BY unsettled.due_date, unsettled.membership_id, unsettled.period_id
      LIMIT ${page.limit + 1} OFFSET ${page.offset}
    ), overdue_page AS MATERIALIZED (
      SELECT
        late.membership_id,
        late.organization_id,
        late.site_id,
        ${memberships.customerId} AS customer_id,
        ${memberships.membershipPlanId} AS membership_plan_id,
        late.due_date AS date,
        ${memberships.importedFromFile} AS imported,
        late.site_name,
        late.site_timezone,
        late.period_id,
        late.period_status,
        late.due_date AS period_due_date,
        late.price_minor AS period_price_minor
      FROM late
      JOIN app.memberships ON ${memberships.organizationId} = late.organization_id
        AND ${memberships.siteId} = late.site_id
        AND ${memberships.id} = late.membership_id
    )`;
}

function previewDetails(planEffective: boolean, periodEffective: boolean) {
  const planSelect = planEffective ? sql`${membershipPlans.name} AS plan` : sql`NULL::text AS plan`;
  const periodSelect = periodEffective
    ? sql`page.period_id AS "periodId"`
    : sql`NULL::uuid AS "periodId"`;
  const paymentStateSelect = periodEffective
    ? sql`CASE WHEN page.period_id IS NULL THEN 'review' ELSE
        CASE
          WHEN page.period_status = 'cancelled' THEN 'cancelled'
          WHEN page.period_status = 'exempt' THEN 'exempt'
          WHEN ${periodSettlements.id} IS NOT NULL THEN 'paid'
          WHEN page.period_due_date < (now() AT TIME ZONE page.site_timezone)::date THEN 'overdue'
          ELSE 'unpaid'
        END
      END AS "paymentState"`
    : sql`'review'::text AS "paymentState"`;
  const amountSelect = periodEffective
    ? sql`CASE WHEN page.period_status = 'expected' AND ${periodSettlements.id} IS NULL
        THEN page.period_price_minor::text END AS "amountMinor"`
    : sql`NULL::text AS "amountMinor"`;
  const planJoin = planEffective
    ? sql`
    LEFT JOIN app.membership_plans ON ${membershipPlans.organizationId} = page.organization_id
        AND ${membershipPlans.id} = page.membership_plan_id`
    : sql``;
  const settlementJoin = periodEffective
    ? sql`
    LEFT JOIN app.period_settlements ON ${periodSettlements.organizationId} = page.organization_id
      AND ${periodSettlements.membershipPeriodId} = page.period_id`
    : sql``;
  return {
    columns: sql`
      page.membership_id AS "membershipId",
      ${periodSelect},
      ${customers.fullName} AS name,
      COALESCE(${customers.firstName}, ${customers.fullName}) AS "firstName",
      ${memberNumberSql} AS "memberNumber",
      ${memberCodeSql} AS "memberCode",
      ${customers.phone} AS phone,
      page.site_name AS site,
      ${planSelect},
      page.membership_plan_id AS "planId",
      page.date::text AS date,
      ${paymentStateSelect},
      page.imported AS imported,
      page.customer_id AS "memberId",
      page.site_id AS "siteId",
      ${amountSelect}`,
    joins: sql`
    JOIN app.customers ON ${customers.organizationId} = page.organization_id
      AND ${customers.siteId} = page.site_id
      AND ${customers.id} = page.customer_id${planJoin}${settlementJoin}`,
  };
}

function previewEffects(scope: CustomerScope, rbacRollout: RbacRolloutState) {
  return {
    plans: isCustomerPermissionEffective(scope, { resource: 'membership-plans', permission: 'plans.read' }, rbacRollout),
    periods: isCustomerPermissionEffective(scope, periodsPermission, rbacRollout),
  };
}

function deadlinePreviewRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  filters: PreviewFilters,
  rbacRollout: RbacRolloutState,
  page: Pagination,
) {
  const effective = previewEffects(scope, rbacRollout);
  const direction = filters.view === 'expired' ? sql`DESC` : sql`ASC`;
  const { columns, joins } = previewDetails(effective.plans, effective.periods);
  const pageTable = filters.view === 'overdue'
    ? sql`${overduePageTables(scope, filters, page)}, page AS (SELECT * FROM overdue_page)`
    : sql`page AS MATERIALIZED (${membershipPageRows(scope, filters, effective.periods, page)})`;
  return tx.execute<DeadlineRow>(sql`
    WITH ${pageTable}
    SELECT${columns}
    FROM page${joins}
    ORDER BY page.date ${direction}, page.membership_id ${direction}${effective.periods ? sql`, page.period_id ASC` : sql``}
  `);
}

function lateDeadlinePreviewRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  rbacRollout: RbacRolloutState,
  page: Pagination,
) {
  const { columns, joins } = previewDetails(previewEffects(scope, rbacRollout).plans, true);
  return tx.execute<DeadlineRow & { view: 'expired' | 'overdue' }>(sql`
    WITH expired_page AS MATERIALIZED (${membershipPageRows(scope, { view: 'expired' }, true, page)}), ${overduePageTables(scope, { view: 'overdue' }, page)}, page AS (
      SELECT 'expired'::text AS view,
        row_number() OVER (ORDER BY date DESC, membership_id DESC, period_id ASC) AS position, expired_page.*
      FROM expired_page
      UNION ALL
      SELECT 'overdue'::text,
        row_number() OVER (ORDER BY date ASC, membership_id ASC, period_id ASC), overdue_page.*
      FROM overdue_page
    )
    SELECT page.view AS view,${columns}
    FROM page${joins}
    ORDER BY page.view, page.position
  `);
}

type TotalledRow = DeadlineRow & { totalCount?: number; totalMinor?: string };

function totalOf(row: TotalledRow | undefined): DeadlineTotal {
  return { count: row?.totalCount ?? 0, amountMinor: row?.totalMinor ?? '0' };
}

function deadlinePage(items: DeadlineRow[], page: Pagination): DeadlinePreviewPage {
  return { items: items.slice(0, page.limit), hasMore: items.length > page.limit };
}

export const DEADLINE_EXPORT_MAX_ROWS = 60_000;

export async function boundedDeadlineExport(fetchBatch: () => Promise<CsvRow[]>, view: DeadlineFilters['view']) {
  const chunks: Buffer[] = [];
  let count = 0;
  for (;;) {
    const rows = await fetchBatch();
    if (count + rows.length > DEADLINE_EXPORT_MAX_ROWS) throw new CustomerDomainError('DEADLINE_EXPORT_TOO_LARGE');
    for (const chunk of deadlinesCsvChunks(rows, view, count === 0)) chunks.push(Buffer.from(chunk));
    count += rows.length;
    if (rows.length < 2_000) return chunks;
  }
}

export const deadlinePermission = { resource: 'memberships', permission: 'memberships.read' } as const;
export const deadlineMemberPermission = { resource: 'members', permission: 'members.read' } as const;
export const periodsPermission = { resource: 'memberships', permission: 'periods.read' } as const;
const paymentsPermission = { resource: 'memberships', permission: 'payments.read' } as const;

@Injectable()
export class MembershipDeadlinesService {
  constructor(
    private readonly database: DatabaseService,
    private readonly rbacRollout: RbacRolloutState = RbacRolloutState.disabled(),
    private readonly credentialGate: CredentialGateService = new CredentialGateService(database),
  ) {}

  async listForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; filters: DeadlineFilters; page: Pagination },
    budget?: IdentityReadBudget,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, filters, page } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, {
          ...deadlinePermission,
          ...(filters.siteId === undefined ? {} : { siteId: filters.siteId }),
        }, false, this.rbacRollout);
        assertCustomerCoGrant(scope, deadlineMemberPermission, this.rbacRollout);
        await reserveReadStatement(tx, budget);
        return this.readPage(tx, scope, filters, page, false, budget);
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async reminderQueueForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; filters: DeadlineFilters },
    budget?: IdentityReadBudget,
  ): Promise<ReminderQueue> {
    const { items, hasMore } = await this.listForRequest(user, () => ({
      ...input(), page: { limit: REMINDER_QUEUE_MAX_ROWS, offset: 0 },
    }), budget);
    return { items: reminderPeople(items), hasMore };
  }

  async reminderStateForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string; subject: ReminderSubject },
    budget?: IdentityReadBudget,
  ): Promise<ReminderState> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id, subject } = input();
        const { view, siteId } = subject;
        const scope = await resolveScope(tx, user.id, organizationId);
        assertCustomerPermission(scope, deadlinePermission, false, this.rbacRollout);
        assertCustomerCoGrant(scope, deadlineMemberPermission, this.rbacRollout);
        const byPeriod = showsUnpaidPeriods(view);
        if (byPeriod) this.assertPeriodAccess(scope);
        const periods = isCustomerPermissionEffective(scope, periodsPermission, this.rbacRollout);
        const dateKind = byPeriod ? 'payment-due' : 'membership-end';
        const periodId = byPeriod ? subject.periodId : null;
        await reserveReadStatement(tx, budget);
        const [row] = await runObservedDatabaseTransaction('membership_reminder_state', async () =>
          messageCheckRow(tx, scope, id, { purpose: 'reminder', dateKind, periodId }, periods, successorRule(view)));
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        const reason = skipReason(row, subject, periods);
        if (reason) return { result: 'skipped', reason };
        await reserveReadStatement(tx, budget);
        const [item]: DeadlineRow[] = await runObservedDatabaseTransaction('membership_deadline_rows', async () =>
          deadlineRows(tx, scope, { view, siteId }, this.rbacRollout, { only: { membershipId: id, periodId } }).limit(1));
        return item ? { result: 'current', item } : { result: 'skipped', reason: 'gone' };
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  async checkMessageForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; id: string; check: MessageCheck },
    budget?: IdentityReadBudget,
  ): Promise<MessageCheckAnswer> {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, id, check } = input();
        const scope = await resolveScope(tx, user.id, organizationId);
        if (check.purpose === 'closure') {
          assertCustomerPermission(scope, { resource: 'closures', permission: 'closures.manage' }, false, this.rbacRollout);
        } else {
          assertCustomerPermission(scope, deadlinePermission, false, this.rbacRollout);
          assertCustomerCoGrant(scope, deadlineMemberPermission, this.rbacRollout);
          if (check.purpose === 'receipt') assertCustomerPermission(scope, periodsPermission, false, this.rbacRollout);
        }
        const periods = check.purpose === 'closure'
          ? false : isCustomerPermissionEffective(scope, periodsPermission, this.rbacRollout);
        const payments = periods && isCustomerPermissionEffective(scope, paymentsPermission, this.rbacRollout);
        await reserveReadStatement(tx, budget);
        if (check.purpose === 'closure') {
          const [result] = await runObservedDatabaseTransaction('closure_message_check', async () => tx
            .execute<{ result?: { state?: string; phone?: string | null; endDate?: string } }>(sql`
              SELECT private.site_closure_message_check(
                ${scope.organizationId}::uuid, ${id}::uuid
              ) AS result
            `));
          const answer = result?.result;
          if (!answer || answer.state === 'denied') {
            throw new CustomerDomainError('FORBIDDEN', 'permission_denied');
          }
          if (answer.state === 'not_found' || typeof answer.endDate !== 'string') {
            throw new CustomerDomainError('NOT_FOUND');
          }
          return decideMessageCheck({
            phone: answer.phone ?? null,
            membershipStatus: 'active',
            startDate: answer.endDate,
            endDate: answer.endDate,
            ended: false,
            hasSuccessor: false,
            periodStatus: null,
            dueDate: null,
            priceMinor: null,
            settlementId: null,
          }, check, { periods: false, payments: false });
        }
        const [row] = await runObservedDatabaseTransaction('membership_message_check', async () =>
          messageCheckRow(tx, scope, id, check, periods));
        if (!row) throw new CustomerDomainError('NOT_FOUND');
        return decideMessageCheck(row, check, { periods, payments });
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  confirmReminder(
    user: AuthenticatedUser,
    organizationHeader: unknown,
    membershipId: unknown,
    key: unknown,
    body: unknown,
  ): Promise<Reminder> {
    return confirmReminder(this.database, this.rbacRollout, user, { organizationHeader, membershipId, key, body });
  }

  async readPreviewPage(
    tx: DatabaseTransaction,
    scope: CustomerScope,
    filters: PreviewFilters,
    page: Pagination,
  ) {
    return this.readPage(tx, scope, filters, page, true);
  }

  async readLatePreviewPages(tx: DatabaseTransaction, scope: CustomerScope, page: Pagination) {
    this.assertPeriodAccess(scope);
    const rows = await runObservedDatabaseTransaction('membership_deadline_rows', () =>
      lateDeadlinePreviewRows(tx, scope, this.rbacRollout, page));
    const pageOf = (wanted: 'expired' | 'overdue') => deadlinePage(
      rows.filter((row) => row.view === wanted).map(({ view: _view, ...item }) => item), page,
    );
    return { expired: pageOf('expired'), overdue: pageOf('overdue') };
  }

  async readPage(
    tx: DatabaseTransaction,
    scope: CustomerScope,
    filters: DeadlineFilters,
    page: Pagination,
    preview = false,
    budget?: IdentityReadBudget,
  ): Promise<DeadlinePreviewPage> {
    if (filters.siteId) {
      await runObservedDatabaseTransaction('membership_deadline_site', () => this.assertSite(tx, scope, filters));
    }
    if (showsUnpaidPeriods(filters.view)) this.assertPeriodAccess(scope);
    const { view, siteId } = filters;
    if (preview && (view === 'upcoming' || view === 'expired' || view === 'overdue')) {
      const items: DeadlineRow[] = await runObservedDatabaseTransaction('membership_deadline_rows', async () =>
        deadlinePreviewRows(tx, scope, { view, siteId }, this.rbacRollout, page));
      return deadlinePage(items, page);
    }
    const totals = view === 'unpaid';
    const read = (limit: number, offset: number): Promise<TotalledRow[]> =>
      runObservedDatabaseTransaction('membership_deadline_rows', async () =>
        deadlineRows(tx, scope, filters, this.rbacRollout, { totals }).limit(limit).offset(offset));
    const rows = await read(page.limit + 1, page.offset);
    const result = deadlinePage(rows.map(({ totalCount: _count, totalMinor: _minor, ...item }) => item), page);
    if (!totals) return result;
    if (rows.length || page.offset === 0) return { ...result, unpaidTotal: totalOf(rows[0]) };
    await reserveReadStatement(tx, budget);
    const [first] = await read(1, 0);
    return { ...result, unpaidTotal: totalOf(first) };
  }

  async exportForRequest(
    user: AuthenticatedUser,
    input: () => { organizationId: string; filters: DeadlineFilters },
    budget?: IdentityReadBudget,
  ) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, filters } = input();
        return readCustomerScope(tx, user, { organizationHeader: organizationId, resource: 'membership-deadlines' }, async (tx, scope) => {
          await this.assertSite(tx, scope, filters);
          const query = deadlineRows(tx, scope, filters, this.rbacRollout).limit(DEADLINE_EXPORT_MAX_ROWS + 1);
          const amounts = filters.view === 'unpaid' ? sql`, "amountMinor", "daysPast"` : sql``;
          await reserveReadStatement(tx, budget);
          await tx.execute(sql`DECLARE deadline_export NO SCROLL CURSOR FOR
            SELECT name, "memberCode", site, plan, date, "paymentState", imported${amounts}
            FROM (${query.getSQL()}) AS deadlines(
              membership_id, period_id, name, first_name, "memberNumber", "memberCode", phone, site, plan, plan_id, date, "paymentState",
              imported, member_id, site_id, "amountMinor"${filters.view === 'unpaid' ? sql`, "daysPast"` : sql``}
            )`);
          return boundedDeadlineExport(async () => {
            await reserveReadStatement(tx, budget);
            return tx.execute<CsvRow>(sql`FETCH FORWARD 2000 FROM deadline_export`);
          }, filters.view);
        });
      }, budget, undefined, 'heavy');
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw error;
      throw translateCustomerDatabaseError(error);
    }
  }

  private assertPeriodAccess(scope: CustomerScope) {
    if (!isCustomerPermissionEffective(scope, periodsPermission, this.rbacRollout)) {
      throw new CustomerDomainError('FORBIDDEN');
    }
  }

  private async assertSite(tx: DatabaseTransaction, scope: CustomerScope, filters: DeadlineFilters) {
    if (!filters.siteId) return;
    const [site] = await tx.select({ id: sites.id }).from(sites)
      .where(and(eq(sites.organizationId, scope.organizationId), eq(sites.id, filters.siteId)));
    if (!site) throw new CustomerDomainError('FORBIDDEN');
  }
}
