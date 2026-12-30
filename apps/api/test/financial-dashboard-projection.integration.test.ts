import { writeFileSync } from 'node:fs';

import { sql, type SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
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

async function readLegacyFor(actor: string, organization = atlas) {
  return gate.withAllowedIdentityRead({ id: actor }, async (tx) => {
    const scope = await resolveScope(tx, actor, organization);
    return service.readSummary(tx, scope);
  }, undefined, 'repeatable read');
}

type ExplainPlanNode = {
  "Node Type"?: unknown;
  "Relation Name"?: unknown;
  "Index Name"?: unknown;
  "Plan Rows"?: unknown;
  "Actual Rows"?: unknown;
  "Actual Loops"?: unknown;
  "Shared Hit Blocks"?: unknown;
  "Shared Read Blocks"?: unknown;
  "Actual Total Time"?: unknown;
  "Actual Startup Time"?: unknown;
  Plans?: unknown;
  [key: string]: unknown;
};

type ExplainDocument = {
  Plan?: ExplainPlanNode;
  "Planning Time"?: unknown;
  "Execution Time"?: unknown;
  Settings?: unknown;
};

type PlanScanNodeFact = {
  relations: string[];
  node_type: string | null;
  relation_name: string | null;
  index_name: string | null;
  plan_rows: number | null;
  actual_rows: number | null;
  actual_loops: number | null;
  shared_hit_blocks: number | null;
  shared_read_blocks: number | null;
  actual_startup_time_ms: number | null;
  actual_total_time_ms: number | null;
};

type PlanFacts = {
  planning_ms: number | null;
  execution_ms: number | null;
  shared_hit_blocks: number | null;
  shared_read_blocks: number | null;
  settings_keys: string[];
  root: {
    node_type: string | null;
    plan_rows: number | null;
    actual_rows: number | null;
    actual_loops: number | null;
    shared_hit_blocks: number | null;
    shared_read_blocks: number | null;
  } | null;
  matching_nodes: PlanScanNodeFact[];
  relation_loops: Record<string, number>;
};

const monitoredRelations = [
  'dashboard_cash_collectors',
  'dashboard_cash_daily',
  'payments',
  'payment_reversals',
] as const;

type MonitoredRelation = (typeof monitoredRelations)[number];

function planNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function planString(value: unknown): string | null {
  return typeof value === 'string' ? value : null;
}

function extractExplainDocument(rows: unknown): ExplainDocument {
  const list = Array.isArray(rows) ? rows : [];
  const first = list[0];
  if (!first || typeof first !== 'object') throw new Error('Missing EXPLAIN row');
  const record = first as Record<string, unknown>;
  const raw = 'QUERY PLAN' in record ? record['QUERY PLAN'] : Object.values(record)[0];
  const parsed: unknown = typeof raw === 'string' ? JSON.parse(raw) : raw;
  if (!Array.isArray(parsed) || parsed.length === 0) throw new Error('Missing EXPLAIN plan');
  const document = parsed[0];
  if (!document || typeof document !== 'object') throw new Error('Invalid EXPLAIN plan');
  return document as ExplainDocument;
}

function walkPlan(node: ExplainPlanNode | null, visit: (node: ExplainPlanNode) => void) {
  if (!node) return;
  visit(node);
  if (Array.isArray(node.Plans)) {
    for (const child of node.Plans) {
      if (child && typeof child === 'object') walkPlan(child as ExplainPlanNode, visit);
    }
  }
}

function collectPlanFacts(document: ExplainDocument): PlanFacts {
  const matchingNodes: PlanScanNodeFact[] = [];
  const root = document.Plan ?? null;
  walkPlan(root, (node) => {
    const relationName = planString(node['Relation Name']);
    const indexName = planString(node['Index Name']);
    const relations = monitoredRelations.filter((relation) =>
      relationName === relation || (indexName !== null && indexName.startsWith(`${relation}_`)));
    if (relations.length === 0) return;
    matchingNodes.push({
      relations: [...relations],
      node_type: planString(node['Node Type']),
      relation_name: relationName,
      index_name: indexName,
      plan_rows: planNumber(node['Plan Rows']),
      actual_rows: planNumber(node['Actual Rows']),
      actual_loops: planNumber(node['Actual Loops']),
      shared_hit_blocks: planNumber(node['Shared Hit Blocks']),
      shared_read_blocks: planNumber(node['Shared Read Blocks']),
      actual_startup_time_ms: planNumber(node['Actual Startup Time']),
      actual_total_time_ms: planNumber(node['Actual Total Time']),
    });
  });
  const settings = document.Settings && typeof document.Settings === 'object'
    ? Object.keys(document.Settings as Record<string, unknown>).sort()
    : [];
  const relationLoops = Object.fromEntries(monitoredRelations.map((relation) => [
    relation,
    matchingNodes
      .filter((node) => node.relations.includes(relation))
      .reduce((sum, node) => sum + (node.actual_loops ?? 0), 0),
  ])) as Record<MonitoredRelation, number>;
  return {
    planning_ms: planNumber(document['Planning Time']),
    execution_ms: planNumber(document['Execution Time']),
    shared_hit_blocks: planNumber(root?.['Shared Hit Blocks']),
    shared_read_blocks: planNumber(root?.['Shared Read Blocks']),
    settings_keys: settings,
    root: root ? {
      node_type: planString(root['Node Type']),
      plan_rows: planNumber(root['Plan Rows']),
      actual_rows: planNumber(root['Actual Rows']),
      actual_loops: planNumber(root['Actual Loops']),
      shared_hit_blocks: planNumber(root['Shared Hit Blocks']),
      shared_read_blocks: planNumber(root['Shared Read Blocks']),
    } : null,
    matching_nodes: matchingNodes,
    relation_loops: relationLoops,
  };
}

async function readWithProjectionPlan(actor: string, organization = atlas) {
  const operations: DatabaseOperationName[] = [];
  const captures: Array<{ sql: string; params: unknown[]; facts: PlanFacts }> = [];
  const previous = getActiveTelemetryRuntime();
  setActiveTelemetryRuntime({
    reportUnexpectedError: () => undefined,
    traceDatabaseOperation: async (operation, run) => {
      operations.push(operation);
      return run(() => undefined);
    },
  });
  try {
    const result = await gate.withAllowedIdentityRead({ id: actor }, async (tx) => {
      const scope = await resolveScope(tx, actor, organization);
      const dialect = new PgDialect();
      const execute = tx.execute.bind(tx);
      const observed = new Proxy(tx, {
        get(target, prop, receiver) {
          if (prop !== 'execute') return Reflect.get(target, prop, receiver);
          return async (query: SQL) => {
            const parsed = dialect.sqlToQuery(query);
            if (!parsed.sql.includes('dashboard_cash_site_state')) return execute(query);
            const explained = await execute(
              sql`EXPLAIN (ANALYZE, BUFFERS, SETTINGS, FORMAT JSON) ${query}`,
            );
            captures.push({
              sql: parsed.sql,
              params: [...parsed.params],
              facts: collectPlanFacts(extractExplainDocument(explained)),
            });
            return execute(query);
          };
        },
      });
      return service.readDashboardCashSummary(observed, scope);
    }, undefined, 'repeatable read');
    return { result, operations, captures };
  } finally {
    setActiveTelemetryRuntime(previous);
  }
}

async function resetAtlasReadiness() {
  await harness.admin`SELECT private.rebuild_dashboard_cash_site(${atlas}, ${atlasOne})`;
  await harness.admin`SELECT private.rebuild_dashboard_cash_site(${atlas}, ${atlasTwo})`;
}

function relationLoops(facts: PlanFacts, relation: MonitoredRelation): number {
  return facts.relation_loops[relation] ?? 0;
}

function paymentScanNodes(facts: PlanFacts): PlanScanNodeFact[] {
  return facts.matching_nodes.filter((node) =>
    node.relations.includes('payments') || node.relations.includes('payment_reversals'));
}

function expectReadyProjectionPlan(facts: PlanFacts) {
  expect(paymentScanNodes(facts)).toEqual([]);
  expect(relationLoops(facts, 'dashboard_cash_collectors')).toBeGreaterThan(0);
  expect(relationLoops(facts, 'dashboard_cash_daily')).toBeGreaterThan(0);
}

function expectPrunedProjectionPlan(facts: PlanFacts) {
  expect(relationLoops(facts, 'dashboard_cash_collectors')).toBe(0);
  expect(relationLoops(facts, 'dashboard_cash_daily')).toBe(0);
  for (const node of facts.matching_nodes) {
    if (node.relations.includes('payments') || node.relations.includes('payment_reversals')) continue;
    expect(node.actual_loops ?? 0).toBe(0);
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
    await tx`SET LOCAL session_replication_role = origin`;
    await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      (${projectionCustomerOne}, ${atlas}, ${atlasOne}, 'Projection', 'One', 'active'),
      (${projectionCustomerTwo}, ${atlas}, ${atlasTwo}, 'Projection', 'Two', 'active')`;
    await tx`SET LOCAL session_replication_role = replica`;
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
    await tx`SET LOCAL session_replication_role = origin`;
    await tx`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status) VALUES
      (${edgeBoundaryCustomer}, ${edgeOrg}, ${edgeBoundarySite}, 'Edge', 'Boundary', 'active'),
      (${edgeDstCustomer}, ${edgeOrg}, ${edgeDstSite}, 'Edge', 'DST', 'active')`;
    await tx`SET LOCAL session_replication_role = replica`;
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

describe('dashboard cash projection read', () => {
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
      netAmountMinor: '9007199254742293',
      reversedCount: 2,
      reversedAmountMinor: '1800',
    };
    expect(owner.today).toEqual(expectedToday);
    expect(compareSummary(
      owner as Parameters<typeof compareSummary>[0],
      await loadSummaryOracle(harness.admin, atlas, null),
    )).toEqual([]);
    expect(owner.sites.find((site) => site.siteId === atlasTwo)).toMatchObject({
      today: zero,
      week: zero,
      month: zero,
    });
    expect(owner.assistants.find((assistant) => assistant.authUserId === activeCollector)?.email)
      .toBe('collector.active@atlas.test');
    expect(owner.assistants.find((assistant) => assistant.authUserId === revokedCollector)?.email)
      .toBe('collector.revoked@atlas.test');
    expect(owner.assistants.find((assistant) => assistant.authUserId === historicalCollector)).toMatchObject({
      email: null,
      today: zero,
      week: zero,
      month: zero,
    });
    expect(owner.collectors.find((c) => 'collectorId' in c && c.collectorId === activeCollector)).toMatchObject({
      kind: 'staff',
      collectorId: activeCollector,
      email: 'collector.active@atlas.test',
      deactivated: false,
    });
    expect(owner.collectors.find((c) => 'collectorId' in c && c.collectorId === revokedCollector)).toMatchObject({
      kind: 'staff',
      collectorId: revokedCollector,
      email: 'collector.revoked@atlas.test',
      role: 'manager',
      deactivated: true,
    });
    expect(owner.collectors.find((c) => 'collectorId' in c && c.collectorId === historicalCollector)).toMatchObject({
      kind: 'unknown',
      collectorId: historicalCollector,
      today: zero,
      week: zero,
      month: zero,
    });

    const restricted = await readFor(customUser);
    expect(restricted.sites.map((site) => site.siteId)).toEqual([atlasOne]);
    expect(restricted.assistants).toEqual([]);
    expect(restricted.collectors.map((c) => c.kind)).toEqual(['viewer', 'others']);
    for (const entry of restricted.collectors) {
      expect(Object.keys(entry).sort()).toEqual(['kind', 'month', 'today', 'week']);
    }
    const allSites = await readFor(summaryAllUser);
    expect(allSites.sites.map((site) => site.siteId).sort()).toEqual([atlasOne, atlasTwo].sort());
    expect(allSites.assistants).toEqual([]);
    expect(allSites.collectors.map((c) => c.kind)).toEqual(['viewer', 'others']);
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
      collectors: [],
      assistants: [],
    });
  });

  it('uses only the ready projection query without running legacy summary rows', async () => {
    const owner = await readObserved(atlasOwner);
    expect(owner.result.today.count).toBe(3);
    expect(owner.operations).toContain('dashboard_cash_projection_rows');
    expect(owner.operations.filter((operation) => operation === 'payments_summary_rows')).toHaveLength(0);
    expect(owner.operations.filter((operation) => operation === 'staff_admin_scope_bind')).toHaveLength(1);
    expect(compareSummary(
      owner.result as Parameters<typeof compareSummary>[0],
      await loadSummaryOracle(harness.admin, atlas, null),
    )).toEqual([]);

    const restricted = await readObserved(customUser);
    expect(restricted.operations).toContain('dashboard_cash_projection_rows');
    expect(restricted.operations.filter((operation) => operation === 'payments_summary_rows')).toHaveLength(0);
    expect(restricted.operations).not.toContain('staff_admin_scope_bind');
  });

  it('falls back to legacy rows for scopes whose visible sites are unready, while ready scopes stay projected', async () => {
    await harness.admin`UPDATE app.dashboard_cash_site_state SET ready = false
      WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
    try {
      const owner = await readObserved(atlasOwner);
      expect(owner.operations).toContain('dashboard_cash_projection_rows');
      expect(owner.operations.filter((operation) => operation === 'payments_summary_rows')).toHaveLength(1);
      expect(owner.result).toEqual(await readLegacyFor(atlasOwner));
      expect(compareSummary(
        owner.result as Parameters<typeof compareSummary>[0],
        await loadSummaryOracle(harness.admin, atlas, null),
      )).toEqual([]);

      const restricted = await readObserved(customUser);
      expect(restricted.operations).toContain('dashboard_cash_projection_rows');
      expect(restricted.operations.filter((operation) => operation === 'payments_summary_rows')).toHaveLength(0);
      expect(restricted.result).toEqual(await readLegacyFor(customUser));
      expect(compareSummary(
        restricted.result as Parameters<typeof compareSummary>[0],
        await loadSummaryOracle(harness.admin, atlas, [atlasOne]),
      )).toEqual([]);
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
      expect(outcome.operations.filter((operation) => operation === 'payments_summary_rows')).toHaveLength(1);
      expect(outcome.result).toEqual(await readLegacyFor(atlasOwner));
      expect(compareSummary(
        outcome.result as Parameters<typeof compareSummary>[0],
        await loadSummaryOracle(harness.admin, atlas, null),
      )).toEqual([]);
    } finally {
      await harness.admin`SELECT private.rebuild_dashboard_cash_site(${atlas}, ${atlasTwo})`;
    }
  });

  it('prunes projected scans when readiness is false or missing and records restricted plan facts', async () => {
    type Readiness = 'all-ready' | 'mixed' | 'all-false' | 'missing';
    type Scenario = {
      label: string;
      actor: string;
      organization: string;
      readiness: Readiness;
      visibleSites: readonly string[] | null;
      fallbackOperations: number;
      plan: 'ready-positive' | 'ready-any' | 'pruned';
    };
    const scenarios: readonly Scenario[] = [
      {
        label: 'all-ready owner', actor: atlasOwner, organization: atlas,
        readiness: 'all-ready', visibleSites: null, fallbackOperations: 0, plan: 'ready-positive',
      },
      {
        label: 'mixed owner', actor: atlasOwner, organization: atlas,
        readiness: 'mixed', visibleSites: null, fallbackOperations: 1, plan: 'pruned',
      },
      {
        label: 'all-false owner', actor: atlasOwner, organization: atlas,
        readiness: 'all-false', visibleSites: null, fallbackOperations: 1, plan: 'pruned',
      },
      {
        label: 'missing state owner', actor: atlasOwner, organization: atlas,
        readiness: 'missing', visibleSites: null, fallbackOperations: 1, plan: 'pruned',
      },
      {
        label: 'zero-collector ready', actor: suspendedOwner, organization: suspendedOrg,
        readiness: 'all-ready', visibleSites: null, fallbackOperations: 0, plan: 'ready-any',
      },
      {
        label: 'restricted actor with one ready visible site', actor: customUser, organization: atlas,
        readiness: 'mixed', visibleSites: [atlasOne], fallbackOperations: 0, plan: 'ready-positive',
      },
    ];
    const recorded: Array<{
      scenario: string;
      actor: string;
      organization: string;
      readiness: Readiness;
      parameters: number;
      fallback_operations: number;
      projection_operations: number;
      plan: PlanFacts;
    }> = [];

    await resetAtlasReadiness();
    try {
      for (const scenario of scenarios) {
        await resetAtlasReadiness();
        if (scenario.readiness === 'mixed') {
          await harness.admin`UPDATE app.dashboard_cash_site_state SET ready = false
            WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
        } else if (scenario.readiness === 'all-false') {
          await harness.admin`UPDATE app.dashboard_cash_site_state SET ready = false
            WHERE organization_id = ${atlas} AND site_id IN (${atlasOne}, ${atlasTwo})`;
        } else if (scenario.readiness === 'missing') {
          await harness.admin`DELETE FROM app.dashboard_cash_site_state
            WHERE organization_id = ${atlas} AND site_id = ${atlasTwo}`;
        }
        try {
          const outcome = await readWithProjectionPlan(scenario.actor, scenario.organization);
          expect(outcome.captures).toHaveLength(1);
          const capture = outcome.captures[0]!;
          expect(capture.params.length).toBeGreaterThan(0);
          expect(capture.sql).toContain('dashboard_cash_site_state');
          const fallbackOperations = outcome.operations.filter((operation) =>
            operation === 'payments_summary_rows').length;
          expect(fallbackOperations).toBe(scenario.fallbackOperations);
          expect(outcome.operations.filter((operation) =>
            operation === 'dashboard_cash_projection_rows')).toHaveLength(1);
          expect(outcome.result).toEqual(await readLegacyFor(scenario.actor, scenario.organization));
          expect(compareSummary(
            outcome.result as Parameters<typeof compareSummary>[0],
            await loadSummaryOracle(harness.admin, scenario.organization, scenario.visibleSites),
          )).toEqual([]);
          expect(paymentScanNodes(capture.facts)).toEqual([]);
          if (scenario.plan === 'ready-positive') expectReadyProjectionPlan(capture.facts);
          if (scenario.plan === 'pruned') expectPrunedProjectionPlan(capture.facts);
          recorded.push({
            scenario: scenario.label,
            actor: scenario.actor,
            organization: scenario.organization,
            readiness: scenario.readiness,
            parameters: capture.params.length,
            fallback_operations: fallbackOperations,
            projection_operations: outcome.operations.filter((operation) =>
              operation === 'dashboard_cash_projection_rows').length,
            plan: capture.facts,
          });
        } finally {
          await resetAtlasReadiness();
        }
      }
    } finally {
      await resetAtlasReadiness();
    }

    const planOutput = process.env.GYMTRACK_PROJECTION_PLAN_OUTPUT;
    if (planOutput) {
      writeFileSync(planOutput, `${JSON.stringify(recorded, null, 2)}\n`);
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
            collectors: [],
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
