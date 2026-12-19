import { HttpException, Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, isNull, lt, lte, ne, sql, type SQL } from 'drizzle-orm';
import type { AuthenticatedUser } from '../auth/auth-user.js';
import { CredentialGateReadException, CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError, type Pagination } from '../customer-domain/index.js';
import { assertCustomerCoGrant, assertCustomerPermission, customerPredicate, isCustomerPermissionEffective, readCustomerScope, resolveScope, type CustomerScope } from '../customer-domain/scope/customer-scope.js';
import { translateCustomerDatabaseError } from '../customer-domain/errors/database-errors.js';
import { DatabaseService, type DatabaseTransaction, type IdentityReadBudget } from '../database/database.service.js';
import { reserveReadStatement } from '../database/read-budget.js';
import { customers, membershipPeriods, membershipPlans, memberships, periodSettlements, sites } from '../database/schema/index.js';
import { periodState } from '../payments/financial-read.service.js';
import { deadlinesCsvChunks, type CsvRow } from './deadlines-csv.js';
import type { PaymentState } from '../payments/validation.js';
import { runObservedDatabaseTransaction } from '../telemetry/telemetry.database.js';

export type DeadlineFilters = {
  view: 'today' | 'upcoming' | 'overdue' | 'expired';
  siteId?: string;
};

export type DeadlineRow = {
  membershipId: string;
  periodId: string | null;
  name: string;
  memberNumber: string;
  phone: string | null;
  site: string;
  plan: string | null;
  planId: string;
  date: string;
  paymentState: Exclude<PaymentState, 'cancelled'> | 'review';
};

export type DeadlinePreviewPage = {
  items: DeadlineRow[];
  hasMore: boolean;
};

export type DashboardDeadlinePreviews = {
  upcoming: DeadlinePreviewPage;
  expired: DeadlinePreviewPage;
};

type DeadlineBucket = 'upcoming' | 'expired';

type DashboardDeadlineRow = DeadlineRow & { bucket: DeadlineBucket };

const DASHBOARD_DEADLINE_PAGE_LIMIT = 6;

function expiredWithoutSuccessor() {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  return and(
    sql`${memberships.status} IN ('active', 'expired')`,
    sql`(${memberships.status} = 'expired' OR (${memberships.status} = 'active' AND ${memberships.endDate} < ${today}))`,
    sql`NOT EXISTS (
      SELECT 1 FROM app.memberships successor
      WHERE successor.organization_id = ${memberships.organizationId}
        AND successor.site_id = ${memberships.siteId}
        AND successor.customer_id = ${memberships.customerId}
        AND successor.id <> ${memberships.id}
        AND successor.status = 'active'
        AND successor.end_date >= ${today}
    )`,
  );
}

function deadlineRows(tx: DatabaseTransaction, scope: CustomerScope, filters: DeadlineFilters, rbacRollout: RbacRolloutState) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const overdue = filters.view === 'overdue';
  const expired = filters.view === 'expired';
  const date = overdue ? membershipPeriods.dueDate : memberships.endDate;
  const utcDay = sql`(now() AT TIME ZONE 'UTC')::date`;
  const expiry = filters.view === 'today'
    ? eq(memberships.endDate, today)
    : and(
      sql`${memberships.endDate} BETWEEN ${utcDay} AND ${utcDay} + 8`,
      gt(memberships.endDate, today), lte(memberships.endDate, sql`${today} + 7`),
    );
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
    name: sql<string>`${customers.firstName} || ' ' || ${customers.lastName}`,
    memberNumber: sql<string>`'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0')`,
    phone: customers.phone,
    site: sites.name,
    plan: membershipPlans.name,
    planId: memberships.membershipPlanId,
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
    .leftJoin(membershipPlans, planEffective
      ? and(eq(membershipPlans.organizationId, memberships.organizationId), eq(membershipPlans.id, memberships.membershipPlanId))
      : sql`false`)
    .leftJoin(membershipPeriods, periodEffective
      ? and(
        eq(membershipPeriods.organizationId, memberships.organizationId),
        eq(membershipPeriods.membershipId, memberships.id),
        overdue ? eq(membershipPeriods.status, 'expected') : and(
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
      filters.siteId ? eq(memberships.siteId, filters.siteId) : undefined,
      overdue
        ? and(eq(membershipPeriods.status, 'expected'), isNull(periodSettlements.id), lt(membershipPeriods.dueDate, today))
        : expired ? expiredWithoutSuccessor() : and(eq(memberships.status, 'active'), expiry),
    ))
    .orderBy(
      expired ? desc(date) : asc(date),
      expired ? desc(memberships.id) : asc(memberships.id),
      asc(membershipPeriods.id),
    )
    .$dynamic();
}

function deadlinePreviewRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  filters: DeadlineFilters,
  rbacRollout: RbacRolloutState,
  page: Pagination,
) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const utcDay = sql`(now() AT TIME ZONE 'UTC')::date`;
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
  const periodJoin = periodEffective
    ? and(
      eq(membershipPeriods.organizationId, memberships.organizationId),
      eq(membershipPeriods.membershipId, memberships.id),
      ne(membershipPeriods.status, 'cancelled'),
      lte(membershipPeriods.startsOn, memberships.endDate),
      gt(membershipPeriods.endsOnExclusive, memberships.endDate),
    )
    : sql`false`;
  const outerPlanJoin = planEffective
    ? sql`${membershipPlans.organizationId} = page.organization_id
        AND ${membershipPlans.id} = page.membership_plan_id`
    : sql`false`;
  const pagePeriodColumns = periodEffective
    ? sql`,
        ${membershipPeriods.id} AS period_id,
        ${membershipPeriods.status} AS period_status,
        ${membershipPeriods.dueDate} AS period_due_date`
    : sql``;
  const pagePeriodJoin = periodEffective
    ? sql`
      LEFT JOIN app.membership_periods ON ${periodJoin}`
    : sql``;
  const periodSelect = periodEffective
    ? sql`page.period_id AS "periodId"`
    : sql`NULL::uuid AS "periodId"`;
  const planSelect = planEffective ? sql`${membershipPlans.name} AS plan` : sql`NULL::text AS plan`;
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
  const planJoin = planEffective
    ? sql`
    LEFT JOIN app.membership_plans ON ${outerPlanJoin}`
    : sql``;
  const settlementJoin = periodEffective
    ? sql`
    LEFT JOIN app.period_settlements ON ${periodSettlements.organizationId} = page.organization_id
      AND ${periodSettlements.membershipPeriodId} = page.period_id`
    : sql``;
  const pagePeriodOrder = periodEffective ? sql`, ${membershipPeriods.id} ASC` : sql``;
  const outerPeriodOrder = periodEffective ? sql`, page.period_id ASC` : sql``;

  return tx.execute<DeadlineRow>(sql`
    WITH page AS MATERIALIZED (
      SELECT
        ${memberships.id} AS membership_id,
        ${memberships.organizationId} AS organization_id,
        ${memberships.siteId} AS site_id,
        ${memberships.customerId} AS customer_id,
        ${memberships.membershipPlanId} AS membership_plan_id,
        ${memberships.endDate} AS date,
        ${sites.name} AS site_name,
        ${sites.timezone} AS site_timezone${pagePeriodColumns}
      FROM app.memberships
      JOIN app.sites ON ${sites.organizationId} = ${memberships.organizationId}
        AND ${sites.id} = ${memberships.siteId}${pagePeriodJoin}
      WHERE ${and(
        customerPredicate(scope, memberships),
        filters.siteId ? eq(memberships.siteId, filters.siteId) : undefined,
        eligibility,
      )}
      ORDER BY ${memberships.endDate} ${direction}, ${memberships.id} ${direction}${pagePeriodOrder}
      LIMIT ${page.limit + 1} OFFSET ${page.offset}
    )
    SELECT
      page.membership_id AS "membershipId",
      ${periodSelect},
      ${customers.firstName} || ' ' || ${customers.lastName} AS name,
      'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0') AS "memberNumber",
      ${customers.phone} AS phone,
      page.site_name AS site,
      ${planSelect},
      page.membership_plan_id AS "planId",
      page.date::text AS date,
      ${paymentStateSelect}
    FROM page
    JOIN app.customers ON ${customers.organizationId} = page.organization_id
      AND ${customers.siteId} = page.site_id
      AND ${customers.id} = page.customer_id${planJoin}${settlementJoin}
    ORDER BY page.date ${direction}, page.membership_id ${direction}${outerPeriodOrder}
  `);
}

function upcomingDeadlineEligibility(today: SQL, utcDay: SQL) {
  return and(
    eq(memberships.status, 'active'),
    sql`${memberships.endDate} BETWEEN ${utcDay} AND ${utcDay} + 8`,
    gt(memberships.endDate, today),
    lte(memberships.endDate, sql`${today} + 7`),
  );
}

function dashboardPageColumns(periodEffective: boolean) {
  return sql`
    ${memberships.id} AS membership_id,
    ${memberships.organizationId} AS organization_id,
    ${memberships.siteId} AS site_id,
    ${memberships.customerId} AS customer_id,
    ${memberships.membershipPlanId} AS membership_plan_id,
    ${memberships.endDate} AS date,
    ${sites.name} AS site_name,
    ${sites.timezone} AS site_timezone${periodEffective ? sql`,
    ${membershipPeriods.id} AS period_id,
    ${membershipPeriods.status} AS period_status,
    ${membershipPeriods.dueDate} AS period_due_date` : sql``}`;
}

function dashboardPageSource(periodEffective: boolean) {
  const periodJoin = periodEffective
    ? sql`
      LEFT JOIN app.membership_periods ON ${and(
        eq(membershipPeriods.organizationId, memberships.organizationId),
        eq(membershipPeriods.membershipId, memberships.id),
        ne(membershipPeriods.status, 'cancelled'),
        lte(membershipPeriods.startsOn, memberships.endDate),
        gt(membershipPeriods.endsOnExclusive, memberships.endDate),
      )}`
    : sql``;
  return sql`
    FROM app.memberships
    JOIN app.sites ON ${sites.organizationId} = ${memberships.organizationId}
      AND ${sites.id} = ${memberships.siteId}${periodJoin}`;
}

function dashboardDecoration(planEffective: boolean, periodEffective: boolean) {
  const periodSelect = periodEffective
    ? sql`page.period_id AS "periodId"`
    : sql`NULL::uuid AS "periodId"`;
  const planSelect = planEffective ? sql`${membershipPlans.name} AS plan` : sql`NULL::text AS plan`;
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
  const periodOrder = periodEffective ? sql`, page.period_id ASC` : sql``;

  return {
    select: sql`page.bucket AS bucket,
      page.membership_id AS "membershipId",
      ${periodSelect},
      ${customers.firstName} || ' ' || ${customers.lastName} AS name,
      'GT-' || lpad(${customers.memberNumber}::text, greatest(6, length(${customers.memberNumber}::text)), '0') AS "memberNumber",
      ${customers.phone} AS phone,
      page.site_name AS site,
      ${planSelect},
      page.membership_plan_id AS "planId",
      page.date::text AS date,
      ${paymentStateSelect}`,
    joins: sql`
    JOIN app.customers ON ${customers.organizationId} = page.organization_id
      AND ${customers.siteId} = page.site_id
      AND ${customers.id} = page.customer_id${planJoin}${settlementJoin}`,
    order: sql`
    ORDER BY
      CASE page.bucket WHEN 'upcoming' THEN 0 WHEN 'expired' THEN 1 ELSE 2 END,
      CASE WHEN page.bucket = 'upcoming' THEN page.date END ASC,
      CASE WHEN page.bucket = 'expired' THEN page.date END DESC,
      CASE WHEN page.bucket = 'upcoming' THEN page.membership_id END ASC,
      CASE WHEN page.bucket = 'expired' THEN page.membership_id END DESC${periodOrder}`,
  };
}

function dashboardPreviewPages(rows: DashboardDeadlineRow[]): DashboardDeadlinePreviews {
  const upcoming: DeadlineRow[] = [];
  const expired: DeadlineRow[] = [];
  for (const row of rows) {
    const { bucket, ...deadline } = row;
    if (bucket === 'upcoming') upcoming.push(deadline);
    else expired.push(deadline);
  }
  const page = (items: DeadlineRow[]): DeadlinePreviewPage => ({
    items: items.slice(0, DASHBOARD_DEADLINE_PAGE_LIMIT),
    hasMore: items.length > DASHBOARD_DEADLINE_PAGE_LIMIT,
  });
  return { upcoming: page(upcoming), expired: page(expired) };
}

function deadlineDashboardPreviewRows(
  tx: DatabaseTransaction,
  scope: CustomerScope,
  rbacRollout: RbacRolloutState,
) {
  const today = sql`(now() AT TIME ZONE ${sites.timezone})::date`;
  const utcDay = sql`(now() AT TIME ZONE 'UTC')::date`;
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
  const decoration = dashboardDecoration(planEffective, periodEffective);
  const periodOrder = periodEffective ? sql`, ${membershipPeriods.id} ASC` : sql``;

  return tx.execute<DashboardDeadlineRow>(sql`
    WITH page AS MATERIALIZED (
      (
        SELECT
          ${sql<DeadlineBucket>`'upcoming'::text`} AS bucket,
          ${dashboardPageColumns(periodEffective)}
        ${dashboardPageSource(periodEffective)}
        WHERE ${and(
          customerPredicate(scope, memberships),
          upcomingDeadlineEligibility(today, utcDay),
        )}
        ORDER BY ${memberships.endDate} ASC, ${memberships.id} ASC${periodOrder}
        LIMIT ${DASHBOARD_DEADLINE_PAGE_LIMIT + 1}
      )
      UNION ALL
      (
        SELECT
          ${sql<DeadlineBucket>`'expired'::text`} AS bucket,
          ${dashboardPageColumns(periodEffective)}
        ${dashboardPageSource(periodEffective)}
        WHERE ${and(
          customerPredicate(scope, memberships),
          expiredWithoutSuccessor(),
        )}
        ORDER BY ${memberships.endDate} DESC, ${memberships.id} DESC${periodOrder}
        LIMIT ${DASHBOARD_DEADLINE_PAGE_LIMIT + 1}
      )
    )
    SELECT ${decoration.select}
    FROM page${decoration.joins}
    ${decoration.order}
  `);
}

export const DEADLINE_EXPORT_MAX_ROWS = 60_000;

export async function boundedDeadlineExport(fetchBatch: () => Promise<CsvRow[]>) {
  const chunks: Buffer[] = [];
  let count = 0;
  for (;;) {
    const rows = await fetchBatch();
    if (count + rows.length > DEADLINE_EXPORT_MAX_ROWS) throw new CustomerDomainError('DEADLINE_EXPORT_TOO_LARGE');
    for (const chunk of deadlinesCsvChunks(rows, count === 0)) chunks.push(Buffer.from(chunk));
    count += rows.length;
    if (rows.length < 2_000) return chunks;
  }
}

export const deadlinePermission = { resource: 'memberships', permission: 'memberships.read' } as const;
export const deadlineMemberPermission = { resource: 'members', permission: 'members.read' } as const;

@Injectable()
export class MembershipDeadlinesService {
  constructor(
    database: DatabaseService,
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
        return this.readPage(tx, scope, filters, page);
      }, budget);
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  async readPreviewPage(
    tx: DatabaseTransaction,
    scope: CustomerScope,
    filters: { view: 'upcoming' | 'expired'; siteId?: string },
    page: Pagination,
  ) {
    return this.readPage(tx, scope, filters, page, true);
  }

  async readDashboardPreviews(
    tx: DatabaseTransaction,
    scope: CustomerScope,
  ): Promise<DashboardDeadlinePreviews> {
    const rows = await runObservedDatabaseTransaction('membership_deadline_rows', () =>
      deadlineDashboardPreviewRows(tx, scope, this.rbacRollout));
    return dashboardPreviewPages(rows);
  }

  async readPage(
    tx: DatabaseTransaction,
    scope: CustomerScope,
    filters: DeadlineFilters,
    page: Pagination,
    preview = false,
  ) {
    if (filters.siteId) {
      await runObservedDatabaseTransaction('membership_deadline_site', () => this.assertSite(tx, scope, filters));
    }
    if (filters.view === 'overdue' && !isCustomerPermissionEffective(
      scope,
      { resource: 'memberships', permission: 'periods.read' },
      this.rbacRollout,
    )) {
      throw new CustomerDomainError('FORBIDDEN');
    }
    const items: DeadlineRow[] = await runObservedDatabaseTransaction('membership_deadline_rows', async () =>
      preview
        ? deadlinePreviewRows(tx, scope, filters, this.rbacRollout, page)
        : deadlineRows(tx, scope, filters, this.rbacRollout).limit(page.limit + 1).offset(page.offset));
    return { items: items.slice(0, page.limit), hasMore: items.length > page.limit };
  }

  async exportForRequest(user: AuthenticatedUser, input: () => { organizationId: string; filters: DeadlineFilters }) {
    try {
      return await this.credentialGate.withAllowedIdentityRead(user, async (tx) => {
        const { organizationId, filters } = input();
        return readCustomerScope(tx, user, { organizationHeader: organizationId, resource: 'membership-deadlines' }, async (tx, scope) => {
          await this.assertSite(tx, scope, filters);
          const query = deadlineRows(tx, scope, filters, this.rbacRollout).limit(DEADLINE_EXPORT_MAX_ROWS + 1);
          await tx.execute(sql`DECLARE deadline_export NO SCROLL CURSOR FOR
            SELECT name, "memberNumber", site, plan, date, "paymentState"
            FROM (${query.getSQL()}) AS deadlines(
              membership_id, period_id, name, "memberNumber", phone, site, plan, plan_id, date, "paymentState"
            )`);
          return boundedDeadlineExport(async () => tx.execute<CsvRow>(sql`FETCH FORWARD 2000 FROM deadline_export`));
        });
      });
    } catch (error) {
      if (error instanceof CredentialGateReadException) throw new HttpException(error.getResponse(), error.getStatus());
      throw translateCustomerDatabaseError(error);
    }
  }

  private async assertSite(tx: DatabaseTransaction, scope: CustomerScope, filters: DeadlineFilters) {
    if (!filters.siteId) return;
    const [site] = await tx.select({ id: sites.id }).from(sites)
      .where(and(eq(sites.organizationId, scope.organizationId), eq(sites.id, filters.siteId)));
    if (!site) throw new CustomerDomainError('FORBIDDEN');
  }
}
