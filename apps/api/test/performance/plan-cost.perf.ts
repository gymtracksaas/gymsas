import { readFileSync, writeFileSync } from 'node:fs';

import { expect, it } from 'vitest';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { MembersReadService } from '../../src/members/members-read.service.js';
import { RegisterAndCollectService } from '../../src/members/register-and-collect.service.js';
import { MembershipPlansReadService } from '../../src/membership-plans/membership-plans-read.service.js';
import { MembershipsReadService } from '../../src/memberships/memberships-read.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { newVerifier } from '../../src/payments/cash-code.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { parsePerfConfig } from './perf-config.js';
import { extraSqlFingerprint, runProvenance } from './perf-provenance.js';
import { rebuildDashboardCashProjection, seedPayments, waitForSafeLocalTime } from './perf-seed.js';
import { deterministicId, roundMs } from './perf-stats.js';
import { perfAnchor, runtimeDatabase } from './perf-support.js';

const { atlas, atlasOwner, atlasOne } = customerFixture;
const owner: AuthenticatedUser = { id: atlasOwner };
const memberId = deterministicId('perf-customer:7');
const pin = '4321';

type Route = { name: string; run: (database: DatabaseService) => Promise<unknown> };

async function loadDashboard(database: DatabaseService) {
  const rollout = RbacRolloutState.disabled();
  const gate = new CredentialGateService(database);
  const sections: string[] = [];
  await new DashboardOverviewService(
    gate, rollout,
    new MembershipDeadlinesService(database, rollout, gate),
    new FinancialReadService(database, rollout, gate),
  ).read(owner, atlas, '/dashboard-overview', new AbortController().signal, () => undefined, (section) => {
    for (const [name, value] of Object.entries(section)) if (value !== null) sections.push(name);
    return Promise.resolve();
  });
  expect(sections).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
}

const routes: Route[] = [
  { name: '/dashboard', run: loadDashboard },
  { name: '/members', run: (database) => new MembersReadService(database)
    .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0 } })) },
  { name: '/members?q=', run: (database) => new MembersReadService(database)
    .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0, q: 'Member' } })) },
  { name: '/members/:memberId', run: async (database) => {
    await new MembersReadService(database).get(owner, atlas, memberId);
    await new MembershipsReadService(database)
      .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0, memberId } }));
  } },
  { name: '/memberships', run: (database) => new MembershipsReadService(database)
    .listForRequest(owner, () => ({ organizationId: atlas, query: { limit: 25, offset: 0, includeRelations: true } })) },
  { name: '/membership-plans', run: (database) => new MembershipPlansReadService(database)
    .list(owner, atlas, () => ({ limit: 25, offset: 0 })) },
  { name: 'register-and-collect', run: (database) => new RegisterAndCollectService(database, RbacRolloutState.disabled())
    .registerAndCollect(owner, atlas, 'plan-cost-register-0000', {
      siteId: atlasOne, firstName: 'Plan', lastName: 'Cost', planId: id(60), pin,
    }) },
];

async function captureStatements(database: DatabaseService, route: Route): Promise<string[]> {
  const statements = new Set<string>();
  Object.assign(database.db.$client.options, { debug: (_connection: number, text: string) => {
    if (/\b(?:app|private)\b/.test(text) && !/\bbootstrap_(?:identity|session)_read\b/.test(text)) statements.add(text);
  } });
  try {
    await route.run(database);
  } finally {
    Object.assign(database.db.$client.options, { debug: false });
  }
  return [...statements];
}

async function explain(database: DatabaseService, statement: string) {
  return database.db.$client.begin(async (tx) => {
    await tx`SELECT set_config('gymtrack.auth_user_id', ${atlasOwner}, true), set_config('jit', 'off', true)`;
    const rows = await tx.unsafe<{ 'QUERY PLAN': string }[]>(`EXPLAIN (GENERIC_PLAN, MEMORY, SUMMARY) ${statement}`);
    const lines = rows.map((row) => row['QUERY PLAN']);
    const text = lines.join('\n');
    const planningAt = lines.findIndex((line) => line.startsWith('Planning:'));
    return {
      planner_memory_kb: Number(/Memory: used=(\d+)kB/.exec(text)?.[1]),
      planning_ms: Number(/Planning Time: ([\d.]+) ms/.exec(text)?.[1]),
      plan_lines: planningAt === -1 ? lines.length : planningAt,
    };
  });
}

function statementLabel(statement: string): string {
  const compact = statement.replace(/\s+/g, ' ').trim();
  if (compact.includes('AS "organizationCount"')) return 'workspace';
  if (compact.includes('WITH expired_page AS MATERIALIZED')) return 'expired and overdue';
  if (compact.includes('WITH page AS MATERIALIZED')) return compact.includes('successor') ? 'expired' : 'upcoming';
  if (compact.includes('dashboard_cash_daily')) return 'cash summary';
  return compact.slice(0, 110);
}

async function measurePlans(harness: CustomerPostgresHarness, samples: number) {
  const results: Record<string, Record<string, unknown>[]> = {};
  for (const route of routes) {
    const database = runtimeDatabase(harness);
    try {
      const statements = await captureStatements(database, route);
      expect(statements.length, route.name).toBeGreaterThan(0);
      const measured = [];
      for (const statement of statements) {
        await explain(database, statement);
        const second = await explain(database, statement);
        const planning = [second.planning_ms];
        for (let sample = 1; sample < samples; sample += 1) planning.push((await explain(database, statement)).planning_ms);
        planning.sort((left, right) => left - right);
        measured.push({
          statement: statementLabel(statement),
          planner_memory_kb: second.planner_memory_kb,
          second_run_planning_ms: roundMs(second.planning_ms),
          median_planning_ms: roundMs(planning[Math.floor(planning.length / 2)]!),
          plan_lines: second.plan_lines,
        });
      }
      results[route.name] = measured;
    } finally {
      await database.onModuleDestroy();
    }
  }
  return results;
}

async function backendMemoryMib(harness: CustomerPostgresHarness) {
  const backends = await harness.admin<{ pid: number }[]>`
    SELECT pid FROM pg_stat_activity WHERE usename = 'gymtrack_runtime' AND backend_type = 'client backend'`;
  expect(backends).toHaveLength(1);
  const status = readFileSync(`/proc/${backends[0]!.pid}/status`, 'utf8');
  const mib = (field: string) => Math.round(Number(new RegExp(`^${field}:\\s+(\\d+) kB`, 'm').exec(status)?.[1]) / 102.4) / 10;
  return { resident_mib: mib('VmRSS'), private_mib: mib('RssAnon') };
}

async function measureBackendMemory(harness: CustomerPostgresHarness) {
  await harness.database.onModuleDestroy();
  const database = runtimeDatabase(harness);
  try {
    await expect.poll(async () => (await harness.admin`
      SELECT 1 FROM pg_stat_activity WHERE usename = 'gymtrack_runtime'`).length).toBe(0);
    await database.db.$client`SELECT 1`;
    const connected = await backendMemoryMib(harness);
    await loadDashboard(database);
    const one = await backendMemoryMib(harness);
    for (let load = 1; load < 10; load += 1) await loadDashboard(database);
    return { connected, after_1_dashboard: one, after_10_dashboards: await backendMemoryMib(harness) };
  } finally {
    await database.onModuleDestroy();
  }
}

it('measures planner memory, planning time and connection memory for the main screens', async () => {
  const { scale } = parsePerfConfig(process.env);
  const anchor = perfAnchor();
  const harness = await startCustomerPostgres({ isolation: 'cluster' });
  try {
    const { admin } = harness;
    await waitForSafeLocalTime(admin);
    await seedPayments(admin, anchor, scale);
    const extra = process.env.GYMTRACK_PERF_EXTRA_SQL;
    if (extra) await admin.unsafe(readFileSync(extra, 'utf8'));
    await rebuildDashboardCashProjection(admin);
    await admin`INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES (${atlas}, true)
      ON CONFLICT (organization_id) DO UPDATE SET cash_pin_required = true`;
    await admin`INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES (${atlas}, ${atlasOwner})
      ON CONFLICT DO NOTHING`;
    await admin`INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
      VALUES (${atlas}, ${atlasOwner}, ${await newVerifier(pin)})
      ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier = excluded.verifier`;
    await admin`ANALYZE`;
    const report = {
      revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
      scale,
      provenance: await runProvenance(admin, {
        anchor: anchor.toISOString(), extra_sql: extraSqlFingerprint(extra),
      }),
      plans: await measurePlans(harness, scale.warmRuns),
      connection_memory: await measureBackendMemory(harness),
    };
    const output = process.env.GYMTRACK_PERF_OUTPUT;
    if (output) writeFileSync(`${output}.plan-cost.json`, `${JSON.stringify(report, null, 2)}\n`);
    else process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
    for (const measured of Object.values(report.plans)) {
      for (const plan of measured) expect(plan.planner_memory_kb).toBeGreaterThan(0);
    }
  } finally {
    await harness.close();
  }
});
