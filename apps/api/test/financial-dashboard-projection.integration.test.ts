import { existsSync } from 'node:fs';

import { sql } from 'drizzle-orm';
import type postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { resolveScope } from '../src/customer-domain/scope/customer-scope.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import {
  getActiveTelemetryRuntime,
  setActiveTelemetryRuntime,
  type DatabaseOperationName,
} from '../src/telemetry/telemetry.runtime.js';
import { compareSummary, loadSummaryOracle } from './performance/dashboard-oracle.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner, atlasOne, atlasTwo, suspendedOrg, suspendedOwner } = customerFixture;
const projectionMigration = new URL(
  '../../../supabase/migrations/20261219090000_dashboard_cash_projection.sql',
  import.meta.url,
);
const hasProjectionMigration = existsSync(projectionMigration);

const activeCollector = id(330);
const activeCollectorMembership = id(331);
const revokedCollector = id(332);
const revokedCollectorMembership = id(333);
const customUser = id(334);
const customMembership = id(335);
const customRole = id(336);
const customAssignment = id(337);
const summaryAllUser = id(338);
const summaryAllMembership = id(339);
const summaryAllAssignmentOne = id(340);
const summaryAllAssignmentTwo = id(341);
const historicalCollector = id(342);
const projectionCustomerOne = id(2_600);
const projectionCustomerTwo = id(2_601);
const projectionMembershipOne = id(2_610);
const projectionMembershipTwo = id(2_611);
const edgeOrg = id(2_700);
const edgeOwner = id(2_701);
const edgeOwnerMembership = id(2_702);
const edgeBoundarySite = id(2_703);
const edgeDstSite = id(2_704);
const edgeBoundaryCustomer = id(2_705);
const edgeBoundaryMembership = id(2_706);
const edgeDstCustomer = id(2_707);
const edgeDstMembership = id(2_708);
const edgePlan = id(2_709);
const dstCollector = id(2_710);
const zero = { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' };

let harness: CustomerPostgresHarness;
let gate: CredentialGateService;
let service: FinancialReadService;

async function readFor(actor: string, organization = atlas) {
  return gate.withAllowedIdentityRead({ id: actor }, async (tx) => {
    const scope = await resolveScope(tx, actor, organization);
    return service.readDashboardCashSummary(tx, scope);
  }, undefined, 'repeatable read');
}

async function pairFor(actor: string, organization = atlas) {
  return gate.withAllowedIdentityRead({ id: actor }, async (tx) => {
    const scope = await resolveScope(tx, actor, organization);
    return {
      legacy: await service.readSummary(tx, scope),
      projected: await service.readDashboardCashSummary(tx, scope),
    };
  }, undefined, 'repeatable read');
}

async function readObserved(actor: string, organization = atlas) {
  const operations: DatabaseOperationName[] = [];
  const previous = getActiveTelemetryRuntime();
  setActiveTelemetryRuntime({
    reportUnexpectedError: () => undefined,
    traceDatabaseOperation: async (operation, run) => {
      operations.push(operation);
      return run(() => undefined);
    },
  });
  try {
    return { result: await readFor(actor, organization), operations };
  } finally {
    setActiveTelemetryRuntime(previous);
  }
}

type AdminTx = postgres.TransactionSql;

let paymentKey = 0;

async function seedPayment(tx: AdminTx, input: {
  organizationId?: string;
  siteId: string;
  customerId: string;
  membershipId: string;
  collector: string;
  amountMinor: bigint;
  receivedAt: Date;
  reversedAt?: Date;
}) {
  const organizationId = input.organizationId ?? atlas;
  paymentKey += 1;
  const periodId = id(1_000 + paymentKey);
  const paymentId = id(1_200 + paymentKey);
  const amountMinor = input.amountMinor.toString();
  await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
      starts_on, ends_on_exclusive, due_date, price_minor, status)
    VALUES (${periodId}, ${organizationId}, ${input.siteId}, ${input.customerId}, ${input.membershipId},
      (date '2018-01-01' + make_interval(months => ${paymentKey}::int))::date,
      (date '2018-01-01' + make_interval(months => ${paymentKey + 1}::int))::date,
      (date '2018-01-01' + make_interval(months => ${paymentKey}::int))::date,
      25000, 'expected')`;
  await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor,
      received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
    VALUES (${paymentId}, ${organizationId}, ${periodId}, ${amountMinor}, ${input.receivedAt},
      ${input.receivedAt}, ${input.collector}, ${input.siteId})`;
  if (input.reversedAt) {
    await tx`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      VALUES (${organizationId}, ${paymentId}, ${atlasOwner}, 'projection parity fixture', ${input.reversedAt})`;
  }
  return paymentId;
}

async function seedFixture() {
  const now = new Date();
  const twoDaysAgo = new Date(now.getTime() - 2 * 86_400_000);
  const ninetyDaysAgo = new Date(now.getTime() - 90 * 86_400_000);
  const hundredDaysAgo = new Date(now.getTime() - 100 * 86_400_000);
  const eightyDaysAgo = new Date(now.getTime() - 80 * 86_400_000);
  const [edges] = await harness.admin<{
    week_start: Date; week_before: Date; month_start: Date; month_before: Date;
  }[]>`
    SELECT date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS week_start,
      (date_trunc('week', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 minute' AS week_before,
      date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' AS month_start,
      (date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 minute' AS month_before`;
  if (!edges) throw new Error('Missing edge boundary clock');
  await harness.admin.begin(async (tx) => {
    await tx`SET LOCAL session_replication_role = replica`;
    await tx`INSERT INTO auth.users VALUES
      (${activeCollector}), (${revokedCollector}), (${historicalCollector}), (${customUser}), (${summaryAllUser})`;
    await tx`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${customRole}, ${atlas}, 'Summary projection reader', 1)`;
    await tx`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      VALUES (${customRole}, 'payments.summary.read')`;
    await tx`INSERT INTO app.staff_memberships
      (id, organization_id, auth_user_id, role, custom_role_id, contact_email, revoked_at) VALUES
      (${activeCollectorMembership}, ${atlas}, ${activeCollector}, 'manager', NULL, 'collector.active@atlas.test', NULL),
      (${revokedCollectorMembership}, ${atlas}, ${revokedCollector}, 'manager', NULL, 'collector.revoked@atlas.test', now()),
      (${customMembership}, ${atlas}, ${customUser}, NULL, ${customRole}, 'summary.custom@atlas.test', NULL),
      (${summaryAllMembership}, ${atlas}, ${summaryAllUser}, NULL, ${customRole}, 'summary.all@atlas.test', NULL)`;
    await tx`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      (${customAssignment}, ${atlas}, ${customMembership}, ${atlasOne}),
      (${summaryAllAssignmentOne}, ${atlas}, ${summaryAllMembership}, ${atlasOne}),
      (${summaryAllAssignmentTwo}, ${atlas}, ${summaryAllMembership}, ${atlasTwo})`;
    await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      (${projectionCustomerOne}, ${atlas}, ${atlasOne}, 'Projection', 'One', 'active'),
      (${projectionCustomerTwo}, ${atlas}, ${atlasTwo}, 'Projection', 'Two', 'active')`;
    await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id) VALUES
      (${projectionMembershipOne}, ${atlas}, ${atlasOne}, ${projectionCustomerOne}, ${id(60)},
        '2018-01-01', '2030-01-01', 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1'),
      (${projectionMembershipTwo}, ${atlas}, ${atlasTwo}, ${projectionCustomerTwo}, ${id(60)},
        '2018-01-01', '2030-01-01', 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1')`;

    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: activeCollector, amountMinor: 1_500n, receivedAt: now,
    });
    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: activeCollector, amountMinor: 700n, receivedAt: now, reversedAt: now,
    });
    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: activeCollector, amountMinor: 1_100n, receivedAt: twoDaysAgo, reversedAt: now,
    });
    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: revokedCollector, amountMinor: 900n, receivedAt: now,
    });
    await seedPayment(tx, {
      siteId: atlasTwo, customerId: projectionCustomerTwo, membershipId: projectionMembershipTwo,
      collector: historicalCollector, amountMinor: 1_300n, receivedAt: ninetyDaysAgo,
    });
    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: activeCollector, amountMinor: 4_400n, receivedAt: hundredDaysAgo, reversedAt: eightyDaysAgo,
    });
    await seedPayment(tx, {
      siteId: atlasOne, customerId: projectionCustomerOne, membershipId: projectionMembershipOne,
      collector: activeCollector, amountMinor: 9_007_199_254_740_993n, receivedAt: now,
    });

    await tx`INSERT INTO auth.users VALUES (${edgeOwner}), (${dstCollector})`;
    await tx`INSERT INTO app.organizations(id, name, slug, status)
      VALUES (${edgeOrg}, 'Edge Fixture', 'edge-fixture', 'active')`;
    await tx`INSERT INTO app.sites(id, organization_id, name, timezone) VALUES
      (${edgeBoundarySite}, ${edgeOrg}, 'Edge Boundary', 'UTC'),
      (${edgeDstSite}, ${edgeOrg}, 'Edge DST', 'America/New_York')`;
    await tx`INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price)
      VALUES (${edgePlan}, ${edgeOrg}, 'Edge Monthly', 1, 250)`;
    await tx`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, contact_email)
      VALUES (${edgeOwnerMembership}, ${edgeOrg}, ${edgeOwner}, 'owner', 'edge.owner@edge.test')`;
    await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      (${edgeBoundaryCustomer}, ${edgeOrg}, ${edgeBoundarySite}, 'Edge', 'Boundary', 'active'),
      (${edgeDstCustomer}, ${edgeOrg}, ${edgeDstSite}, 'Edge', 'DST', 'active')`;
    await tx`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id) VALUES
      (${edgeBoundaryMembership}, ${edgeOrg}, ${edgeBoundarySite}, ${edgeBoundaryCustomer}, ${edgePlan},
        '2018-01-01', '2030-01-01', 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1'),
      (${edgeDstMembership}, ${edgeOrg}, ${edgeDstSite}, ${edgeDstCustomer}, ${edgePlan},
        '2018-01-01', '2030-01-01', 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1')`;
    for (const [receivedAt, amount] of [
      [edges.week_start, 3_101n],
      [edges.week_before, 3_102n],
      [edges.month_start, 3_201n],
      [edges.month_before, 3_202n],
    ] as const) {
      await seedPayment(tx, {
        organizationId: edgeOrg, siteId: edgeBoundarySite,
        customerId: edgeBoundaryCustomer, membershipId: edgeBoundaryMembership,
        collector: edgeOwner, amountMinor: amount, receivedAt,
      });
    }
    for (const [receivedAt, amount] of [
      ['2026-03-08T04:59:59Z', 101n],
      ['2026-03-08T05:00:00Z', 102n],
      ['2026-03-08T07:30:00Z', 103n],
      ['2026-03-09T03:59:59Z', 104n],
      ['2026-03-09T04:00:00Z', 105n],
      ['2026-11-01T03:59:59Z', 106n],
      ['2026-11-01T04:00:00Z', 107n],
      ['2026-11-01T05:30:00Z', 108n],
      ['2026-11-02T04:59:59Z', 109n],
      ['2026-11-02T05:00:00Z', 110n],
    ] as const) {
      await seedPayment(tx, {
        organizationId: edgeOrg, siteId: edgeDstSite,
        customerId: edgeDstCustomer, membershipId: edgeDstMembership,
        collector: dstCollector, amountMinor: amount, receivedAt: new Date(receivedAt),
      });
    }
    await seedPayment(tx, {
      organizationId: edgeOrg, siteId: edgeDstSite,
      customerId: edgeDstCustomer, membershipId: edgeDstMembership,
      collector: edgeOwner, amountMinor: 111n, receivedAt: now,
    });
  });
  await harness.admin`SELECT private.rebuild_dashboard_cash_site(s.organization_id, s.id)
    FROM app.sites s ORDER BY s.organization_id, s.id`;
}

describe.skipIf(!hasProjectionMigration)('dashboard cash projection read', () => {
  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template' });
    gate = new CredentialGateService(harness.database);
    service = new FinancialReadService(
      harness.database,
      new RbacRolloutState(['payments.summary.read']),
      gate,
    );
    await seedFixture();
  }, 60_000);

  afterAll(async () => {
    await harness?.close();
  });

  it('matches the legacy summary for owner, custom and site-restricted roles with exact totals and labels', async () => {
    for (const [actor, organization] of [
      [atlasOwner, atlas],
      [summaryAllUser, atlas],
      [customUser, atlas],
    ] as const) {
      const { legacy, projected } = await pairFor(actor, organization);
      expect(projected).toEqual(legacy);
    }

    const owner = await readFor(atlasOwner);
    const expectedToday = {
      count: 3,
      netAmountMinor: '9007199254743393',
      reversedCount: 2,
      reversedAmountMinor: '1800',
    };
    expect(owner.today).toEqual(expectedToday);
    expect(owner.week).toEqual(expectedToday);
    expect(owner.month).toEqual(expectedToday);
    expect(owner.sites.find((site) => site.siteId === atlasTwo)).toMatchObject({
      today: zero,
      week: zero,
      month: zero,
    });
    expect(owner.assistants.find((assistant) => assistant.authUserId === activeCollector)?.email)
      .toBe('collector.active@atlas.test');
    expect(owner.assistants.find((assistant) => assistant.authUserId === revokedCollector)?.email)
      .toBeNull();
    expect(owner.assistants.find((assistant) => assistant.authUserId === historicalCollector)).toMatchObject({
      email: null,
      today: zero,
      week: zero,
      month: zero,
    });

    const restricted = await readFor(customUser);
    expect(restricted.sites.map((site) => site.siteId)).toEqual([atlasOne]);
    const allSites = await readFor(summaryAllUser);
    expect(allSites.sites.map((site) => site.siteId).sort()).toEqual([atlasOne, atlasTwo].sort());
  });

  it('matches the legacy summary for an organization with no payment history', async () => {
    const { legacy, projected } = await pairFor(suspendedOwner, suspendedOrg);
    expect(projected).toEqual(legacy);
    expect(projected).toEqual({
      currency: 'MAD',
      today: zero,
      week: zero,
      month: zero,
      sites: [],
      assistants: [],
    });
  });

  it('uses only the ready projection query without running legacy summary rows', async () => {
    const owner = await readObserved(atlasOwner);
    expect(owner.result.today.count).toBe(3);
    expect(owner.operations).toContain('dashboard_cash_projection_rows');
    expect(owner.operations).not.toContain('payments_summary_rows');
    expect(owner.operations.filter((operation) => operation === 'staff_admin_scope_bind')).toHaveLength(1);

    const restricted = await readObserved(customUser);
    expect(restricted.operations).toContain('dashboard_cash_projection_rows');
    expect(restricted.operations).not.toContain('payments_summary_rows');
    expect(restricted.operations).not.toContain('staff_admin_scope_bind');
  });

  it('falls back to legacy rows for scopes whose visible sites are unready, while ready scopes stay projected', async () => {
    await harness.admin`UPDATE app.dashboard_cash_site_state SET ready = false
      WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
    try {
      const owner = await readObserved(atlasOwner);
      expect(owner.operations).toContain('dashboard_cash_projection_rows');
      expect(owner.operations).toContain('payments_summary_rows');
      expect(owner.result).toEqual((await pairFor(atlasOwner)).legacy);

      const restricted = await readObserved(customUser);
      expect(restricted.operations).toContain('dashboard_cash_projection_rows');
      expect(restricted.operations).not.toContain('payments_summary_rows');
      expect(restricted.result).toEqual((await pairFor(customUser)).legacy);
    } finally {
      await harness.admin`UPDATE app.dashboard_cash_site_state SET ready = true
        WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
    }
  });

  it('treats a missing visible site state row as unready and falls back to legacy rows', async () => {
    await harness.admin`DELETE FROM app.dashboard_cash_site_state
      WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
    try {
      const outcome = await readObserved(atlasOwner);
      expect(outcome.operations).toContain('dashboard_cash_projection_rows');
      expect(outcome.operations).toContain('payments_summary_rows');
      expect(outcome.result).toEqual((await pairFor(atlasOwner)).legacy);
    } finally {
      await harness.admin`SELECT private.rebuild_dashboard_cash_site(${atlas}, ${atlasTwo})`;
    }
  });

  it('matches legacy and the site-local oracle at week/month boundaries and across DST transitions', async () => {
    const { legacy, projected } = await pairFor(edgeOwner, edgeOrg);
    expect(projected).toEqual(legacy);
    expect(compareSummary(
      projected as Parameters<typeof compareSummary>[0],
      await loadSummaryOracle(harness.admin, edgeOrg, null),
    )).toEqual([]);
    expect(projected.sites.map((site) => site.siteId).sort())
      .toEqual([edgeBoundarySite, edgeDstSite].sort());

    const rows = await harness.admin<{
      event_day: string; net_count: string; net_amount_minor: string;
    }[]>`
      SELECT event_day::text, net_count::text, net_amount_minor::text
      FROM app.dashboard_cash_daily
      WHERE organization_id = ${edgeOrg}
        AND site_id = ${edgeDstSite}
        AND collector_auth_user_id = ${dstCollector}
      ORDER BY event_day`;
    expect(rows).toEqual([
      { event_day: '2026-03-07', net_count: '1', net_amount_minor: '101' },
      { event_day: '2026-03-08', net_count: '3', net_amount_minor: '309' },
      { event_day: '2026-03-09', net_count: '1', net_amount_minor: '105' },
      { event_day: '2026-10-31', net_count: '1', net_amount_minor: '106' },
      { event_day: '2026-11-01', net_count: '3', net_amount_minor: '324' },
      { event_day: '2026-11-02', net_count: '1', net_amount_minor: '110' },
    ]);
  });

  it('reuses one runtime connection across sequential actors without leaking identity or rows', async () => {
    const order: Array<[string, string]> = [
      [atlasOwner, atlas],
      [summaryAllUser, atlas],
      [customUser, atlas],
      [suspendedOwner, suspendedOrg],
      [edgeOwner, edgeOrg],
      [atlasOwner, atlas],
    ];
    const expected = new Map<string, unknown>();
    for (let pass = 0; pass < 2; pass += 1) {
      for (const [actor, organization] of order) {
        const result = await readFor(actor, organization);
        const key = `${actor}:${organization}`;
        if (expected.has(key)) expect(result).toEqual(expected.get(key));
        else expected.set(key, result);
        if (actor === customUser) {
          expect(result.sites.map((site) => site.siteId)).toEqual([atlasOne]);
        }
        if (actor === atlasOwner) {
          expect(result.sites.some((site) => site.siteId === atlasTwo)).toBe(true);
        }
        if (actor === edgeOwner) {
          expect(result.sites.every((site) =>
            site.siteId === edgeBoundarySite || site.siteId === edgeDstSite)).toBe(true);
        }
        if (actor === suspendedOwner) {
          expect(result).toEqual({
            currency: 'MAD',
            today: zero,
            week: zero,
            month: zero,
            sites: [],
            assistants: [],
          });
        }
      }
    }

    const stateRows = await harness.database.db.execute<{
      actor: string | null;
      collectors: string;
      daily: string;
    }>(sql`
      SELECT nullif(current_setting('gymtrack.auth_user_id', true), '') AS actor,
        (SELECT count(*)::text FROM app.dashboard_cash_collectors) AS collectors,
        (SELECT count(*)::text FROM app.dashboard_cash_daily) AS daily`);
    const state = stateRows[0];
    expect(state).toEqual({ actor: null, collectors: '0', daily: '0' });
  });
});
