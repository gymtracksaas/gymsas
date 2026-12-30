/**
 * Database-free harness for the financial services (GYM-93).
 *
 * The financial read and write services are exercised against a fake
 * `DatabaseService` that serves the Drizzle chains they actually use
 * (`select().from().innerJoin().leftJoin().where()`, `orderBy().limit().offset()`,
 * `execute()` and `insert()`), so the authorization contract can be asserted
 * without a database.
 *
 * The fixture expresses what the live state resolves to: the staff membership
 * row, the organization status, the site assignments, the stored role
 * permission keys and the rows the financial query returns.
 *
 * Two properties matter for the entitlement question and are modelled here
 * rather than assumed:
 *
 * - The organization header is a claim, not a grant. The staff membership row
 *   is returned only when the claimed organization AND the verified user id
 *   both match the row, so a forged organization header resolves to no live
 *   membership and is denied exactly like a real database would deny it.
 * - Every data-mutating statement is recorded, so a denied operation can be
 *   shown to have written no period, no idempotency receipt and no audit
 *   event. The organization mutex is a lock, not a write, and is recorded
 *   separately.
 *
 * Fidelity limit — this harness models the authorization decision and the
 * write side effects, and nothing else. It is not a tenant model and it is
 * not RLS proof:
 *
 * - It does not reproduce the database's row-level isolation. The fake serves
 *   the rows the fixture declares, so what a caller can see is exactly what
 *   the test wrote into the fixture.
 * - It does not filter the fake role-permission rows by organization. The
 *   granted keys are handed to the scope resolver unfiltered, while the live
 *   resolution bounds a role to its own organization through
 *   `app.staff_roles.organization_id` in the API's `loadCustomRolePermissions`
 *   and through the row-level policy of `app.staff_role_permissions`.
 * - It does not roll back. A failed write stays visible in the recorded
 *   writes, where the database would undo it with its transaction.
 *
 * A test written against this harness therefore cannot prove cross-organization
 * isolation and must never be counted as such. Row-level isolation, the RLS
 * branches and the trigger behaviour are proven only by the restricted
 * PostgreSQL suite (`apps/api/test/financial-rbac.integration.test.ts`),
 * which has not been executed.
 */
import { getTableName, QueryPromise, SQL, sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';

import type {
  DatabaseService,
  DatabaseTransaction,
} from '../database/database.service.js';
import type { FoundDuplicate } from '../members/possible-duplicates.js';
import type { PaymentState } from './validation.js';

export type FakeStaffMembership = {
  id: string;
  authUserId: string;
  organizationId: string;
  role: 'owner' | 'manager' | null;
  customRoleId: string | null;
};

export type FakePeriod = {
  id: string;
  organizationId: string;
  siteId: string;
  customerId: string;
  membershipId: string;
  startsOn: string;
  endsOnExclusive: string;
  dueDate: string;
  priceMinor: bigint;
  status: 'expected' | 'exempt' | 'cancelled';
  exemptReason: string | null;
  createdAt: Date;
};

export type FakePeriodRow = {
  period: FakePeriod;
  state: PaymentState;
  paymentId: string | null;
  timezone: string;
  localDate: string;
};

export type FakeReversal = {
  id: string;
  organizationId: string;
  paymentId: string;
  reversedByAuthUserId: string;
  reason: string;
  reversedAt: Date;
};

export type FakePayment = {
  id: string;
  organizationId: string;
  membershipPeriodId: string;
  amountMinor: bigint;
  currency: string;
  method: string;
  receivedAt: Date;
  recordedAt: Date;
  recordedByAuthUserId: string;
  collectedSiteId: string;
  backdateReason: string | null;
};

export type FakePaymentRow = {
  payment: FakePayment;
  siteId: string;
  collectionSiteId?: string | null;
  memberId: string | null;
  membershipId: string | null;
  memberCode?: number | null;
  state: PaymentState | null;
  reversal: FakeReversal | null;
  recordedByEmail?: string | null;
  recordedByName?: string | null;
  recordedByRole?: 'owner' | 'manager' | null;
  recordedByMembershipId?: string | null;
};

export type FakeAgreement = {
  id: string;
  organizationId: string;
  siteId: string;
  customerId: string;
  membershipPlanId: string;
  startDate: string;
  endDate: string;
  priceMinor: bigint;
  intervalMonths: number;
  calendarRuleId: string;
  currency: string;
  status: 'active' | 'expired' | 'cancelled' | 'suspended';
  createdAt: Date;
  updatedAt: Date;
};

export type FakePlan = {
  id: string;
  organizationId: string;
  name: string;
  durationMonths: number;
  price: string;
  isActive: boolean;
};

export type FakeSite = {
  id: string;
  organizationId: string;
  name: string;
  timezone: string;
};

export type FakeCustomerRow = {
  id: string;
  organizationId: string;
  siteId: string;
  fullName: string;
  firstName: string | null;
  lastName: string | null;
  phone: string | null;
  email: string | null;
  status: 'active' | 'inactive';
  memberNumber: string;
  memberCode: number;
  createdAt: Date;
  updatedAt: Date;
};

export type FinancialFixture = {
  /** The live staff membership of the caller, or null when there is none. */
  membership: FakeStaffMembership | null;
  organizationId: string;
  organizationStatus: 'active' | 'suspended' | 'provisioning';
  /** Catalogue keys stored on the caller's custom role. */
  grantedPermissionKeys: string[];
  /** Sites the caller's staff membership is assigned to. */
  siteIds: string[];
  /** Rows the period query returns. */
  periods: FakePeriodRow[];
  /** Rows the payment query returns. */
  payments: FakePaymentRow[];
  receiptDetails?: Record<string, unknown>[];
  /** The agreement a period is generated for. */
  agreement: FakeAgreement | null;
  /** Status of the Member behind the agreement. */
  memberStatus: 'active' | 'inactive' | null;
  /** A previous idempotency receipt for the same actor and key. */
  previousCommand: { resourceId?: string; requestHash: string } | null;
  previousCommands?: Array<{ key: string; operation: string; resourceId?: string; requestHash: string }>;
  /** The period an INSERT INTO app.membership_periods creates. */
  insertedPeriod: FakePeriod | null;
  insertedMembership?: FakeAgreement | null;
  insertedCustomerId?: string;
  nextMemberNumber?: bigint;
  plans?: FakePlan[];
  siteRows?: FakeSite[];
  customerRows?: FakeCustomerRow[];
  duplicates?: FoundDuplicate[];
  cashPinRequired?: boolean;
  insuranceDecision?: { settings: import('../gym-details/gym-details.validation.js').InsuranceSettings | null; paidOn: string;
    coverage: { startsOn: string; endsOn: string | null; cancelled: boolean }[] };
  staffCashPin?: { verifier: string; failures: number; blockedUntil: Date | null } | null;
  /** A table whose insert fails, to model a failing receipt or audit write. */
  failInsertTable: string | null;
};

export type RecordedWrite = {
  kind: 'insert' | 'statement';
  /** The table written to, when the write is a Drizzle insert. */
  table: string | null;
  /** The SQL text, when the write is a raw statement. */
  sql: string | null;
  /** The inserted values, when the write is a Drizzle insert. */
  values: unknown;
};

export type FinancialHarness = {
  database: DatabaseService;
  fixture: FinancialFixture;
  /** Every data-mutating statement the transaction performed. */
  writes: RecordedWrite[];
  /** Every SQL statement the transaction performed, locks included. */
  statements: string[];
  /** The tables every resolved select read from, in order. */
  selects: string[];
};

const dialect = new PgDialect();

/** Bound parameters of the conditions a query carries, for entitlement checks. */
function conditionParams(conditions: readonly unknown[]): unknown[] {
  const params: unknown[] = [];
  for (const condition of conditions) {
    if (condition === undefined || condition === null) continue;
    try {
      params.push(...dialect.sqlToQuery(condition as never).params);
    } catch {
      // A condition the fake cannot introspect contributes no parameters.
    }
  }
  return params;
}

type SelectBuilder = QueryPromise<unknown[]> & {
  getSQL: () => ReturnType<typeof sql>;
  from: (table: unknown) => SelectBuilder;
  as: (name: string) => SelectBuilder;
  innerJoin: (table: unknown, condition?: unknown) => SelectBuilder;
  leftJoin: (table: unknown, condition?: unknown) => SelectBuilder;
  leftJoinLateral: (table: unknown, condition?: unknown) => SelectBuilder;
  where: (condition?: unknown) => SelectBuilder;
  groupBy: (...columns: unknown[]) => SelectBuilder;
  orderBy: (...columns: unknown[]) => SelectBuilder;
  limit: (count: number) => SelectBuilder;
  offset: (count: number) => SelectBuilder;
  $dynamic: () => SelectBuilder;
};

/**
 * A chainable, awaitable stand-in for a Drizzle select.
 *
 * The rows are resolved when the builder is awaited, so the chain order the
 * services use (`where` then `orderBy`/`limit`/`offset`, or `limit` alone)
 * behaves like the real builder.
 */
function selectBuilder(
  resolve: (table: string | null, params: unknown[]) => unknown[],
  projection?: Record<string, unknown>,
): SelectBuilder {
  let table: string | null = null;
  const conditions: unknown[] = [];
  let limit: number | undefined;
  let offset = 0;

  class FinancialSelect extends QueryPromise<unknown[]> {
    getSQL() {
      return sql`SELECT 1`;
    }
    from(next: unknown) {
      if (next instanceof SQL && dialect.sqlToQuery(next).sql.includes('private.payment_ledger_first_page(')) {
        table = 'payments';
        return this;
      }
      if (next && typeof next === 'object' && '__sourceTable' in next) {
        const sub = next as { __sourceTable: string | null; __sourceConditions?: unknown[] };
        table = sub.__sourceTable;
        if (sub.__sourceConditions) conditions.push(...sub.__sourceConditions);
        return this;
      }
      try {
        table = getTableName(next as never);
      } catch {
        table = null;
      }
      return this;
    }

    as() {
      return Object.assign({}, projection ?? {}, {
        __sourceTable: table,
        __sourceConditions: [...conditions],
      }) as unknown as SelectBuilder;
    }

    innerJoin(_next: unknown, condition?: unknown) {
      if (condition !== undefined) conditions.push(condition);
      return this;
    }

    leftJoinLateral() {
      return this;
    }

    leftJoin(_next: unknown, condition?: unknown) {
      if (condition !== undefined) conditions.push(condition);
      return this;
    }

    where(condition?: unknown) {
      if (condition !== undefined) conditions.push(condition);
      return this;
    }

    groupBy() {
      return this;
    }

    orderBy() {
      return this;
    }

    limit(count: number) {
      limit = count;
      return this;
    }

    offset(count: number) {
      offset = count;
      return this;
    }

    $dynamic() {
      return this;
    }

    async execute(): Promise<unknown[]> {
      const rows = resolve(table, conditionParams(conditions));
      return limit === undefined
        ? rows.slice(offset)
        : rows.slice(offset, offset + limit);
    }
  }

  return new FinancialSelect();
}
/**
 * Whether a row's site is visible to the caller's scope.
 *
 * This mirrors the query predicate the financial reads use: an Owner sees the
 * whole organization, every other role sees only its assigned sites, and a
 * role assigned to no site sees nothing. The fake applies it so the legacy
 * contract (an empty list, never a denial) is observable.
 */
function siteVisible(fixture: FinancialFixture, siteId: string): boolean {
  const membership = fixture.membership;
  if (membership === null) return false;
  if (membership.role === 'owner') return true;
  return fixture.siteIds.includes(siteId);
}

function rowsFor(
  fixture: FinancialFixture,
  table: string | null,
  params: unknown[],
): unknown[] {
  switch (table) {
    case 'staff_memberships': {
      const membership = fixture.membership;
      // The organization header is a claim: the row is only visible when the
      // claimed organization and the verified user both match it.
      if (
        membership === null ||
        !params.includes(membership.organizationId) ||
        !params.includes(membership.authUserId)
      )
        return [];
      return [
        {
          id: membership.id,
          role: membership.role,
          customRoleId: membership.customRoleId,
          permissionKeys: fixture.grantedPermissionKeys,
          siteIds: fixture.siteIds,
          organizationStatus: fixture.organizationStatus,
        },
      ];
    }
    case 'organizations': {
      if (!params.includes(fixture.organizationId)) return [];
      return [{ status: fixture.organizationStatus }];
    }
    case 'staff_role_permissions':
      return fixture.grantedPermissionKeys.map((key) => ({ key }));
    case 'site_assignments':
      return fixture.siteIds.map((siteId) => ({ siteId }));
    case 'membership_periods': {
      const rows = fixture.periods.filter((row) =>
        siteVisible(fixture, row.period.siteId),
      );
      return rows.map((row) => ({ ...row.period, ...row }));
    }
    case 'payments': {
      const rows = fixture.payments.filter((row) => siteVisible(fixture, row.siteId));
      return rows.map((row) => ({ ...row.payment, ...row }));
    }
    case 'memberships': {
      const rows = [fixture.agreement, ...(fixture.insertedMembership ? [fixture.insertedMembership] : [])];
      return rows.filter((row) => row !== null && params.includes(row.id) && siteVisible(fixture, row.siteId))
        .map((row) => {
          const site = fixture.siteRows?.find((candidate) => candidate.id === row?.siteId);
          return { ...row, timezone: site?.timezone, siteName: site?.name ?? '' };
        });
    }
    case 'customers': {
      const rows = fixture.customerRows ?? [];
      const matched = rows.filter((row) => params.includes(row.id) && siteVisible(fixture, row.siteId));
      if (matched.length) return matched;
      if (fixture.memberStatus === null) return [];
      const site = fixture.agreement?.siteId;
      if (site === undefined || !siteVisible(fixture, site)) return [];
      return [{ status: fixture.memberStatus }];
    }
    case 'membership_plans': {
      const plans = fixture.plans ?? [];
      const matched = plans.filter((plan) => params.includes(plan.id));
      return matched.length ? matched : plans;
    }
    case 'sites': {
      const siteRows = fixture.siteRows ?? [];
      const matched = siteRows.filter((site) => params.includes(site.id));
      return matched.length ? matched : siteRows;
    }
    case 'idempotency_requests': {
      const keyed = (fixture.previousCommands ?? []).filter((record) =>
        params.includes(record.key) && params.includes(record.operation),
      );
      if (keyed.length) return keyed;
      return fixture.previousCommand === null ? [] : [fixture.previousCommand];
    }
    case null:
    default:
      return [];
  }
}

/**
 * Build the fake database the financial services run against.
 *
 * The returned harness exposes the fixture (mutable, so a test can change the
 * live state between calls), the recorded writes and the recorded statements.
 */
export function financialHarness(fixture: FinancialFixture): FinancialHarness {
  const writes: RecordedWrite[] = [];
  const statements: string[] = [];
  const selects: string[] = [];

  const tx = {
    transaction: async <T>(work: (nested: DatabaseTransaction) => Promise<T>): Promise<T> => work(tx as unknown as DatabaseTransaction),
    $with: (name: string) => ({ as: (builder: SelectBuilder): SelectBuilder => builder.as(name) }),
    with: (): DatabaseTransaction => tx as unknown as DatabaseTransaction,
    select: (projection?: Record<string, unknown>) =>
      selectBuilder((table, params) => {
        if (table !== null) selects.push(table);
        const insuranceDecision = fixture.insuranceDecision ?? { settings: null, paidOn: '2026-01-15', coverage: [] };
        const rows = rowsFor(fixture, table, params).map(row => projection?.insuranceDecision === undefined
          ? row : { ...(row as Record<string, unknown>), insuranceDecision });
        if (table === 'sites' && projection?.plan) {
          const plan = fixture.plans?.find(item => params.includes(item.id));
          const previous = projection.previous === undefined
            ? undefined
            : rowsFor(fixture, 'idempotency_requests', dialect.sqlToQuery(projection.previous as never).params)[0] ?? null;
          return rows.map(site => ({
            ...(projection.cashPinRequired === undefined ? {} : { cashPinRequired: fixture.cashPinRequired === true }),
            ...(previous === undefined ? {} : { previous }),
            ...(projection.duplicates === undefined ? {} : { duplicates: fixture.duplicates ?? null }),
            ...(projection.insuranceDecision === undefined ? {} : { insuranceDecision }),
            siteName: (site as FakeSite).name,
            timezone: (site as FakeSite).timezone,
            plan,
          }));
        }
        if (table === 'memberships' && projection?.payment) {
          return (rows as FakeAgreement[]).map(membership => {
            const member = fixture.customerRows?.find(item => item.id === membership.customerId);
            const site = fixture.siteRows?.find(item => item.id === membership.siteId);
            const plan = fixture.plans?.find(item => item.id === membership.membershipPlanId);
            const period = fixture.periods.find(item => item.period.membershipId === membership.id)?.period;
            const payment = fixture.payments.find(item => item.payment.membershipPeriodId === period?.id)?.payment;
            return { membership, member, site, plan, period, payment };
          });
        }
        return rows;
      }, projection),
    insert: (table: unknown) => ({
      values: (values: unknown) => {
        const name = getTableName(table as never);
        for (const row of Array.isArray(values) ? values : [values]) {
          writes.push({
            kind: 'insert',
            table: name,
            sql: null,
            values: row,
          });
          if (fixture.failInsertTable === name)
            throw { code: 'XX000', message: 'write failed' };
          if (name === 'idempotency_requests') {
            const receipt = row as {
              idempotencyKey?: string;
              operation?: string;
              resourceId?: string;
              requestHash?: string;
            };
            fixture.previousCommand = {
              ...(receipt.resourceId === undefined
                ? {}
                : { resourceId: receipt.resourceId }),
              requestHash: receipt.requestHash ?? '',
            };
            fixture.previousCommands = [...(fixture.previousCommands ?? []), {
              key: receipt.idempotencyKey ?? '',
              operation: receipt.operation ?? '',
              ...(receipt.resourceId === undefined
                ? {}
                : { resourceId: receipt.resourceId }),
              requestHash: receipt.requestHash ?? '',
            }];
          }
        }
        return { getSQL: () => sql`insert into ${sql.identifier(name)}` };
      },
    }),
    execute: async (statement: unknown) => {
      const query = dialect.sqlToQuery(statement as never);
      if (/credential_gate_allows_business_access/.test(query.sql))
        return [{ authUserId: null, allowed: true, organizationStatus: null }];
      statements.push(query.sql);
      if (/pg_advisory_xact_lock/.test(query.sql)) return [];
      if (/private\.payment_receipt_details\(/.test(query.sql)) return fixture.receiptDetails ?? [];
      if (/private\.membership_shifted_dates\(/.test(query.sql)) return [];
      if (/^\s*INSERT INTO app\.organization_cash_settings/.test(query.sql)) {
        const previouslyRequired = fixture.cashPinRequired === true;
        fixture.cashPinRequired = query.params[1] === true;
        writes.push({ kind: 'statement', table: null, sql: query.sql, values: null });
        return [{ previouslyRequired }];
      }
      if (/FROM app\.organization_cash_settings/.test(query.sql))
        return [{ cashPinRequired: fixture.cashPinRequired === true }];
      if (/FROM private\.staff_cash_pin_verifiers|FROM private\.staff_cash_pins/.test(query.sql)) {
        const pin = fixture.staffCashPin;
        return pin === null || pin === undefined
          ? []
          : [{ verifier: pin.verifier, blocked: pin.blockedUntil !== null, dirty: pin.failures > 0 || pin.blockedUntil !== null }];
      }
      if (/UPDATE private\.staff_cash_pins/.test(query.sql)) {
        const pin = fixture.staffCashPin;
        if (pin === null || pin === undefined) return [];
        const locked = pin.failures >= 4;
        if (locked) pin.blockedUntil = new Date();
        else pin.failures += 1;
        writes.push({ kind: 'statement', table: null, sql: query.sql, values: null });
        return [{ locked }];
      }
      if (/^\s*insert/i.test(query.sql)) {
        writes.push({ kind: 'statement', table: null, sql: query.sql, values: null });
        if (/INSERT INTO app\.memberships/.test(query.sql))
          return fixture.insertedMembership ? [fixture.insertedMembership] : [];
        if (/INSERT INTO app\.customers/.test(query.sql)) {
          if (fixture.insertedCustomerId === undefined) return [];
          const [organizationId, siteId, fullName, firstName, lastName, phone, email, status] = query.params as [
            string, string, string, string | null, string | null, string | null, string | null, string,
          ];
          const instant = new Date('2026-01-15T10:00:00.000Z');
          const insertedCustomer = {
            id: fixture.insertedCustomerId,
            organizationId,
            siteId,
            fullName,
            firstName,
            lastName,
            phone,
            email,
            status: status as 'active' | 'inactive',
            memberNumber: (fixture.nextMemberNumber ?? 1n).toString(),
            memberCode: 100,
            createdAt: instant,
            updatedAt: instant,
          };
          fixture.customerRows = [...(fixture.customerRows ?? []), insertedCustomer];
          return [insertedCustomer];
        }
        if (/INSERT INTO app\.payments/.test(query.sql)) {
          const [id, organizationId, periodId, amountMinor, recordedBy, siteId] =
            query.params as [string, string, string, string, string, string];
          const instant = new Date('2026-01-15T10:00:00.000Z');
          fixture.payments.push({
            payment: {
              id,
              organizationId,
              membershipPeriodId: periodId,
              amountMinor: BigInt(amountMinor),
              currency: 'MAD',
              method: 'cash',
              receivedAt: instant,
              recordedAt: instant,
              recordedByAuthUserId: recordedBy,
              collectedSiteId: siteId,
              backdateReason: null,
            },
            siteId,
            memberId: fixture.agreement?.customerId ?? '',
            membershipId: fixture.agreement?.id ?? '',
            state: 'unpaid',
            reversal: null,
          });
          return [];
        }
        const created = fixture.insertedPeriod;
        if (/INSERT INTO app\.membership_periods/.test(query.sql) && created !== null) {
          fixture.periods.push({
            period: created,
            state: 'unpaid',
            paymentId: null,
            timezone: 'Africa/Casablanca',
            localDate: '2026-01-15',
          });
          return [{ id: created.id, status: created.status, createdAt: created.createdAt }];
        }
        return [];
      }
      return [];
    },
  };

  const identity = async <T>(
    _authUserId: string,
    work: (transaction: DatabaseTransaction) => Promise<T>,
  ): Promise<T> => work(tx as unknown as DatabaseTransaction);

  const database = {
    withIdentity: identity,
    withIdentityWrite: identity,
  } as unknown as DatabaseService;

  return { database, fixture, writes, statements, selects };
}
