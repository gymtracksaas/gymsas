import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { dirname, join } from 'node:path';

import { compareDrivers } from './compare-drivers.js';
import {
  dashboardAcceptanceFailures,
  dashboardPlanTargets,
  measureDashboardLadder,
  measureDashboardLifecycle,
  measureDashboardStatements,
  seedDashboardActors,
  type Workload,
} from './dashboard-scenarios.js';
import { compactPlan, deterministicId, hostState, roundMs, summary } from './perf-stats.js';
import { ConfigService } from '@nestjs/config';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { RegisterAndCollectService } from '../../src/members/register-and-collect.service.js';
import { newVerifier } from '../../src/payments/cash-code.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const anchor = new Date(process.env.GYMTRACK_PERF_ANCHOR ?? new Date().toISOString());
if (Number.isNaN(anchor.getTime())) throw new Error('GYMTRACK_PERF_ANCHOR must be an ISO instant');

const scale = {
  members: positive('GYMTRACK_PERF_MEMBERS', 10_000),
  payments: positive('GYMTRACK_PERF_PAYMENTS', 100_000),
  warmRuns: positive('GYMTRACK_PERF_WARM_RUNS', 15),
  warmupRuns: positive('GYMTRACK_PERF_WARMUP_RUNS', 3),
  concurrency: positive('GYMTRACK_PERF_CONCURRENCY', 8),
};

const mode = process.env.GYMTRACK_PERF_MODE ?? 'acceptance';
if (mode !== 'acceptance' && mode !== 'stress') throw new Error('GYMTRACK_PERF_MODE must be acceptance or stress');

const ladder = {
  levels: (process.env.GYMTRACK_PERF_LADDER_LEVELS ?? '1,2,4,8').split(',').map(Number),
  rounds: positive('GYMTRACK_PERF_LADDER_ROUNDS', 5),
  workloads: (process.env.GYMTRACK_PERF_LADDER_WORKLOADS ?? 'owner,restricted,single_tenant,mixed_tenant').split(',') as Workload[],
};
if (ladder.levels.some((level) => !Number.isInteger(level) || level < 1)) throw new Error('GYMTRACK_PERF_LADDER_LEVELS must list positive integers');

function positive(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined) return fallback;
  const value = Number(raw);
  if (!Number.isInteger(value) || value < 1) throw new Error(`${name} must be a positive integer`);
  return value;
}

const { atlas, atlasOwner, atlasManager, dualUser, atlasOne, atlasTwo } = customerFixture;
const owner: AuthenticatedUser = { id: atlasOwner };
const manager: AuthenticatedUser = { id: atlasManager };

const firstPeriodId = deterministicId('perf-period:1');

type Scenario = { name: string; note: string; run: (service: FinancialReadService) => Promise<unknown> };

const scenarios: Scenario[] = [
  { name: 'summary.owner', note: 'recent receipts plus historical zero groups for every collector/site pair',
    run: (service) => service.summary(owner, atlas) },
  { name: 'ledger.owner.first_page', note: 'recorded_at desc, id tie-breaker, 25 rows',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0 }) },
  { name: 'ledger.owner.deep_page', note: 'offset 5000, same order and filters',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 5_000 }) },
  { name: 'ledger.owner.collector_and_dates', note: 'collector plus local received-date range',
    run: (service) => service.payments(owner, atlas, {
      limit: 25, offset: 0, recordedByAuthUserId: atlasManager,
      receivedFrom: new Date(anchor.getTime() - 365 * 86400000).toISOString().slice(0, 10),
      receivedTo: anchor.toISOString().slice(0, 10),
    }) },
  ...(['unpaid', 'overdue'] as const).map((state): Scenario => ({
    name: state === 'unpaid' ? 'ledger.owner.state' : 'ledger.owner.overdue',
    note: `reversed receipts on ${state} periods before pagination`,
    run: async (service) => {
      const page = await service.payments(owner, atlas, { limit: 25, offset: 0, state });
      if (!page.items.length || page.items.some((item) => item.periodState !== state)) {
        throw new Error(`No representative ${state} page. Check fixture scale and anchor against the database date.`);
      }
      return page;
    },
  })),
  { name: 'ledger.owner.member', note: 'single member ledger',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0, memberId: deterministicId('perf-customer:7') }) },
  { name: 'ledger.manager_site.first_page', note: 'manager scoped to one assigned site',
    run: (service) => service.payments(manager, atlas, { limit: 25, offset: 0 }) },
  { name: 'periods.owner.first_page', note: 'membership periods with state projection',
    run: (service) => service.periods(owner, atlas, { limit: 25, offset: 0 }) },
  { name: 'period.owner.single', note: 'single period by id, including settlement state',
    run: (service) => service.period(owner, atlas, firstPeriodId) },
];

type Phase = 'admission' | 'acquire' | 'finish';

function timedTelemetry() {
  let statements = 0;
  let transactions = 0;
  let errors = 0;
  let phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
  const runtime: TelemetryRuntime = {
    reportUnexpectedError: () => {
      errors += 1;
    },
    traceDatabaseOperation: async (operation, work) => {
      if (operation === 'identity_read' || operation === 'identity_write') transactions += 1;
      return work((phase, elapsedMs) => {
        phases[phase].push(elapsedMs);
      });
    },
    countDatabaseStatement: () => {
      statements += 1;
    },
  };
  return {
    runtime,
    take() {
      const counted = { statements, transactions, errors, phases };
      statements = 0;
      transactions = 0;
      errors = 0;
      phases = { admission: [], acquire: [], finish: [] };
      return counted;
    },
  };
}

async function seed(admin: CustomerPostgresHarness['admin']) {
  const anchorIso = anchor.toISOString();
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`CREATE FUNCTION pg_temp.perf_uuid(seed text) RETURNS uuid LANGUAGE sql IMMUTABLE AS $$
      SELECT (substr(h, 1, 8) || '-' || substr(h, 9, 4) || '-4' || substr(h, 14, 3)
        || '-a' || substr(h, 18, 3) || '-' || substr(h, 21, 12))::uuid
      FROM (SELECT md5(seed) AS h) hashed
    $$`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      SELECT pg_temp.perf_uuid('perf-customer:' || n), ${atlas},
        CASE WHEN n % 2 = 0 THEN ${atlasOne}::uuid ELSE ${atlasTwo}::uuid END,
        'Perf', 'Member ' || n, 'active'
      FROM generate_series(1, ${scale.members}) n`;
    await sql`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id,
        start_date, end_date, status, price_minor, interval_months, currency, calendar_rule_id)
      SELECT pg_temp.perf_uuid('perf-membership:' || c.id::text), c.organization_id, c.site_id, c.id, ${id(60)}::uuid,
        (${anchorIso}::timestamptz)::date - 400 + (n % 5)::int, (${anchorIso}::timestamptz)::date + (n % 60)::int - 20,
        'active', 25000, 1, 'MAD', 'calendar_anniversary_v1'
      FROM (SELECT id, organization_id, site_id, row_number() OVER (ORDER BY id) AS n
        FROM app.customers WHERE organization_id = ${atlas}) c`;
    await sql`CREATE TEMP TABLE perf_memberships ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY m.id) AS n, m.id, m.site_id, m.customer_id
      FROM app.memberships m
      JOIN app.customers c ON c.id = m.customer_id
      WHERE m.organization_id = ${atlas} AND c.first_name = 'Perf'`;
    await sql`CREATE TEMP TABLE perf_payments ON COMMIT DROP AS
      SELECT pg_temp.perf_uuid('perf-period:' || g) AS period_id, pg_temp.perf_uuid('perf-payment:' || g) AS payment_id,
        m.id AS membership_id, m.site_id, m.customer_id,
        ${anchorIso}::timestamptz
          - (row_number() OVER (PARTITION BY m.id ORDER BY g DESC) - 1) * interval '31 days'
          - (g % 14) * interval '1 day' - (g % 60) * interval '1 minute' AS received_at,
        (ARRAY[${atlasOwner}::uuid, ${atlasManager}::uuid, ${dualUser}::uuid])[1 + (g % 3)] AS collector,
        g, (${anchorIso}::timestamptz AT TIME ZONE 'UTC')::date
          + CASE WHEN m.n % 2 = 0 THEN 7 ELSE -7 END
          - 31 * (row_number() OVER (PARTITION BY m.id ORDER BY g DESC) - 1)::int AS due_date
      FROM generate_series(1, ${scale.payments}) g
      JOIN perf_memberships m ON m.n = 1 + (g % (SELECT count(*) FROM perf_memberships))`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT period_id, ${atlas}, site_id, customer_id, membership_id, due_date,
        due_date + 31, due_date, 25000, 'expected'
      FROM perf_payments`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT payment_id, ${atlas}, period_id, 25000, received_at, received_at, collector, site_id FROM perf_payments`;
    await sql`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      SELECT ${atlas}, period_id, payment_id FROM perf_payments WHERE g % 33 <> 0`;
    await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      SELECT ${atlas}, payment_id, ${atlasOwner}, 'perf reversal',
        CASE WHEN g % 300 = 0
          THEN greatest(received_at, ${anchorIso}::timestamptz - ((g / 300) % 6) * interval '1 day')
          ELSE least(${anchorIso}::timestamptz, received_at + ((g % 20) || ' days')::interval) END
      FROM perf_payments WHERE g % 33 = 0`;
  });
  const extra = process.env.GYMTRACK_PERF_EXTRA_SQL;
  if (extra) await admin.unsafe(readFileSync(extra, 'utf8'));
  await admin`ANALYZE`;
}

function runtimeDatabase(harness: CustomerPostgresHarness): DatabaseService {
  return new DatabaseService(new ConfigService({
    DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
  }));
}

async function measureCold(harness: CustomerPostgresHarness) {
  const measurements: Record<string, { cold_ms: number; transactions: number; statements: number }> = {};
  for (const scenario of scenarios) {
    const database = runtimeDatabase(harness);
    const counter = timedTelemetry();
    setActiveTelemetryRuntime(counter.runtime);
    try {
      const service = new FinancialReadService(database, RbacRolloutState.disabled());
      const started = performance.now();
      await scenario.run(service);
      const counted = counter.take();
      measurements[scenario.name] = {
        cold_ms: roundMs(performance.now() - started),
        transactions: counted.transactions,
        statements: counted.statements,
      };
    } finally {
      setActiveTelemetryRuntime(undefined);
      await database.onModuleDestroy();
    }
  }
  return measurements;
}

async function measureWarm(harness: CustomerPostgresHarness) {
  const counter = timedTelemetry();
  const service = new FinancialReadService(harness.database, RbacRolloutState.disabled());
  setActiveTelemetryRuntime(counter.runtime);
  const measurements: Record<string, unknown> = {};
  try {
    for (const scenario of scenarios) {
      for (let run = 0; run < scale.warmupRuns; run += 1) await scenario.run(service);
      counter.take();
      const wall: number[] = [];
      const phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
      let statements = 0;
      let transactions = 0;
      for (let run = 0; run < scale.warmRuns; run += 1) {
        const started = performance.now();
        await scenario.run(service);
        wall.push(performance.now() - started);
        const counted = counter.take();
        statements += counted.statements;
        transactions += counted.transactions;
        for (const phase of ['admission', 'acquire', 'finish'] as const) phases[phase].push(...counted.phases[phase]);
      }
      const totalSeconds = wall.reduce((sum, value) => sum + value, 0) / 1000;
      measurements[scenario.name] = {
        note: scenario.note,
        warm: {
          ...summary(wall),
          throughput_per_s: totalSeconds > 0 ? Math.round((wall.length / totalSeconds) * 100) / 100 : null,
        },
        transactions_per_run: Math.round((transactions / scale.warmRuns) * 100) / 100,
        statements_per_run: Math.round((statements / scale.warmRuns) * 100) / 100,
        admission: summary(phases.admission),
        acquire: summary(phases.acquire),
        finish: summary(phases.finish),
      };
    }
    return measurements;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

async function measureContention(harness: CustomerPostgresHarness) {
  const counter = timedTelemetry();
  const service = new FinancialReadService(harness.database, RbacRolloutState.disabled());
  setActiveTelemetryRuntime(counter.runtime);
  const scenariosUnderLoad = ['summary.owner', 'ledger.owner.first_page', 'ledger.two_gyms'];
  const results: Record<string, { errors: number } & Record<string, unknown>> = {};
  try {
    for (const name of scenariosUnderLoad) {
      const scenario = scenarios.find((candidate) => candidate.name === name);
      const read = (index: number) => {
        if (name === 'ledger.two_gyms') {
          return service.payments({ id: dualUser }, index % 2 ? customerFixture.rif : atlas, { limit: 25, offset: 0 });
        }
        if (!scenario) throw new Error(`Unknown contention scenario ${name}`);
        return scenario.run(service);
      };
      for (let run = 0; run < scale.warmupRuns; run += 1) await read(run);
      counter.take();
      const wall: number[] = [];
      const phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
      let errors = 0;
      let statements = 0;
      let transactions = 0;
      for (let round = 0; round < scale.warmRuns; round += 1) {
        const started = performance.now();
        const settled = await Promise.allSettled(
          Array.from({ length: scale.concurrency }, (_, index) => read(index)),
        );
        wall.push(performance.now() - started);
        errors += settled.filter((result) => result.status === 'rejected').length;
        const counted = counter.take();
        statements += counted.statements;
        transactions += counted.transactions;
        for (const phase of ['admission', 'acquire', 'finish'] as const) phases[phase].push(...counted.phases[phase]);
      }
      const totalSeconds = wall.reduce((sum, value) => sum + value, 0) / 1000;
      const attempts = scale.concurrency * scale.warmRuns;
      const completed = attempts - errors;
      results[name] = {
        concurrency: scale.concurrency,
        samples: attempts,
        successful: completed,
        failure_rate: errors / attempts,
        attempted_per_s: totalSeconds > 0 ? Math.round((attempts / totalSeconds) * 100) / 100 : null,
        errors,
        round: summary(wall),
        throughput_per_s: totalSeconds > 0 ? Math.round((completed / totalSeconds) * 100) / 100 : null,
        statements_per_attempt: Math.round((statements / attempts) * 100) / 100,
        transactions_per_attempt: Math.round((transactions / attempts) * 100) / 100,
        admission: summary(phases.admission),
        acquire: summary(phases.acquire),
        finish: summary(phases.finish),
      };
    }
    return results;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

async function serverFacts(harness: CustomerPostgresHarness) {
  const settings = await harness.admin<{ name: string; setting: string }[]>`
    SELECT name, setting FROM pg_settings
    WHERE name IN ('server_version', 'shared_buffers', 'work_mem', 'max_connections', 'jit', 'timezone')
    ORDER BY name`;
  return Object.fromEntries(settings.map((row) => [row.name, row.setting]));
}

type PlanTarget = { name: string; run: (database: DatabaseService) => Promise<unknown> };

const planTargets: PlanTarget[] = [
  ...scenarios.map((scenario): PlanTarget => ({
    name: scenario.name,
    run: (database) => scenario.run(new FinancialReadService(database, RbacRolloutState.disabled())),
  })),
  ...dashboardPlanTargets,
];

const planLimit = 60_000;

function misestimates(plan: string) {
  const nodes = [...plan.matchAll(/^\s*(?:->\s+)?(.+?)\s+\(cost=[\d.]+\.\.[\d.]+ rows=(\d+) width=\d+\) \(actual time=[\d.]+\.\.[\d.]+ rows=([\d.]+) loops=(\d+)\)/gm)]
    .map(([, node, estimated, actual, loops]) => ({
      node: node.slice(0, 90), estimated: Number(estimated), actual: Number(actual), loops: Number(loops),
    }));
  return nodes
    .map((node) => ({ ...node, ratio: Math.max(node.estimated, node.actual, 1) / Math.max(Math.min(node.estimated, node.actual), 1) }))
    .filter((node) => node.ratio >= 10 && Math.max(node.estimated, node.actual) >= 100)
    .sort((left, right) => right.ratio - left.ratio)
    .slice(0, 6);
}

async function explainPlans(harness: CustomerPostgresHarness) {
  const { admin } = harness;
  const [{ data_directory: dataDirectory }] = await admin<{ data_directory: string }[]>`SHOW data_directory`;
  const log = join(dirname(dataDirectory), 'server.log');
  await admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
  await admin.unsafe(`ALTER ROLE gymtrack_runtime SET session_preload_libraries = 'auto_explain'`);
  for (const [setting, value] of [
    ['auto_explain.log_min_duration', '0'], ['auto_explain.log_analyze', 'on'], ['auto_explain.log_buffers', 'on'],
    ['auto_explain.log_timing', 'on'], ['auto_explain.log_format', 'text'], ['auto_explain.log_nested_statements', 'off'],
    ['auto_explain.log_parameter_max_length', '0'],
  ] as const) {
    await admin.unsafe(`ALTER ROLE gymtrack_runtime SET ${setting} = '${value}'`);
  }
  const database = runtimeDatabase(harness);
  const plans: Record<string, {
    wall_ms: number;
    statements: number;
    planning_ms: number;
    execution_ms: number;
    buffers: Record<string, number>;
    slowest_plan: string;
    cash_summary_plan?: string;
    plans_truncated: boolean;
    misestimates: ReturnType<typeof misestimates>;
  }> = {};
  try {
    for (const scenario of planTargets) {
      await scenario.run(database);
      await admin`SELECT pg_stat_statements_reset()`;
      const before = readFileSync(log, 'utf8').length;
      const started = performance.now();
      await scenario.run(database);
      const wall = performance.now() - started;
      const entries = readFileSync(log, 'utf8').slice(before).split(/\n(?=\S+ \S+ \S+ \[\d+\] LOG:)/)
        .map((entry) => ({ entry, duration: Number(/duration: ([\d.]+) ms/.exec(entry)?.[1] ?? 0) }))
        .filter(({ duration }) => duration > 0);
      const slowest = [...entries].sort((left, right) => right.duration - left.duration)[0];
      const [totals] = await admin`
        SELECT sum(total_plan_time) AS planning, sum(total_exec_time) AS execution,
          sum(shared_blks_hit)::int AS hit, sum(shared_blks_read)::int AS read,
          sum(shared_blks_dirtied)::int AS dirtied, sum(shared_blks_written)::int AS written
        FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
      if (!totals || !totals.planning || !slowest) throw new Error('Missing restricted-role query statistics');
      if (scenario.name.startsWith('ledger.')) {
        expect(entries.some(({ entry }) => entry.includes('payments_summary_collector_groups_idx'))).toBe(false);
      }
      const cashSummary = entries.find(({ entry }) => entry.includes('collector_groups'));
      plans[scenario.name] = {
        wall_ms: roundMs(wall),
        statements: entries.length,
        planning_ms: roundMs(Number(totals.planning)),
        execution_ms: roundMs(Number(totals.execution)),
        buffers: { hit: totals.hit, read: totals.read, dirtied: totals.dirtied, written: totals.written },
        slowest_plan: compactPlan(slowest?.entry ?? '').slice(0, planLimit),
        ...(cashSummary ? { cash_summary_plan: compactPlan(cashSummary.entry).slice(0, planLimit) } : {}),
        plans_truncated: compactPlan(slowest?.entry ?? '').length > planLimit || (cashSummary ? compactPlan(cashSummary.entry).length > planLimit : false),
        misestimates: misestimates(entries.map(({ entry }) => entry).join('\n')),
      };
    }
  } finally {
    await database.onModuleDestroy();
    await admin.unsafe(`ALTER ROLE gymtrack_runtime RESET ALL`);
  }
  return plans;
}

async function measureRegisterWrites(harness: CustomerPostgresHarness) {
  const { admin } = harness;
  await admin`
    INSERT INTO app.organization_cash_settings(organization_id, cash_pin_required) VALUES (${atlas}, true)
    ON CONFLICT (organization_id) DO UPDATE SET cash_pin_required = true`;
  await admin`
    INSERT INTO private.staff_cash_pins(organization_id, auth_user_id) VALUES (${atlas}, ${atlasOwner})
    ON CONFLICT DO NOTHING`;
  await admin`
    INSERT INTO private.staff_cash_pin_verifiers(organization_id, auth_user_id, verifier)
    VALUES (${atlas}, ${atlasOwner}, ${await newVerifier('4321')})
    ON CONFLICT (organization_id, auth_user_id) DO UPDATE SET verifier = excluded.verifier`;
  const database = runtimeDatabase(harness);
  const service = new RegisterAndCollectService(database, RbacRolloutState.disabled());
  const register = (seed: string) => service.registerAndCollect(owner, atlas, `perf-register-${seed}-0000`, {
    siteId: atlasOne, firstName: 'Perf', lastName: `Register ${seed}`, planId: id(60), pin: '4321',
  });
  const walls: number[] = [];
  try {
    for (let run = 0; run < scale.warmupRuns; run += 1) await register(`warmup-${run}`);
    await admin`SELECT pg_stat_statements_reset()`;
    for (let run = 0; run < scale.warmRuns; run += 1) {
      const started = performance.now();
      await register(`measured-${run}`);
      walls.push(performance.now() - started);
    }
  } finally {
    await database.onModuleDestroy();
  }
  const rows = await admin<{ statement: string; calls: number; planning: number; execution: number }[]>`
    SELECT coalesce((regexp_match(query, 'INSERT INTO (app\\.\\w+)'))[1], 'other') AS statement,
      sum(calls)::int AS calls, sum(total_plan_time) AS planning, sum(total_exec_time) AS execution
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel
    GROUP BY 1 ORDER BY 1`;
  const statements = Object.fromEntries(rows.map((row) => [row.statement, {
    calls: row.calls,
    planning_ms_per_call: roundMs(Number(row.planning) / row.calls),
    execution_ms_per_call: roundMs(Number(row.execution) / row.calls),
  }]));
  for (const table of ['app.customers', 'app.memberships', 'app.membership_periods', 'app.payments', 'app.period_settlements']) {
    if (statements[table]?.calls !== scale.warmRuns) throw new Error(`Missing ${table} insert statistics`);
  }
  return { register_and_collect: { wall: summary(walls), statements } };
}

describe('database performance baseline', () => {
  it('measures representative financial reads on a deterministic seeded dataset', async () => {
    const harness = await startCustomerPostgres({ isolation: 'cluster', runtimeConnections: 4, trackPlanning: process.env.GYMTRACK_PERF_PLANS !== '0' });
    try {
      if (process.env.GYMTRACK_PERF_PLANS !== '0') await harness.admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
      const hostStart = hostState();
      const seedStarted = performance.now();
      await seed(harness.admin);
      await seedDashboardActors(harness.admin, anchor);
      await harness.admin`ANALYZE`;
      const seeded = Math.round(performance.now() - seedStarted);
      const [counts] = await harness.admin<{
        payments: string;
        reversals: string;
        members: string;
        periods: string;
      }[]>`SELECT (SELECT count(*) FROM app.payments) AS payments,
          (SELECT count(*) FROM app.payment_reversals) AS reversals,
          (SELECT count(*) FROM app.customers) AS members,
          (SELECT count(*) FROM app.membership_periods) AS periods`;
      const dashboardContext = {
        admin: harness.admin,
        database: harness.database,
        freshDatabase: () => runtimeDatabase(harness),
        dataset: `members=${scale.members},payments=${scale.payments}`,
        scale,
        statistics: process.env.GYMTRACK_PERF_PLANS !== '0',
      };
      const lifecycle = await measureDashboardLifecycle(dashboardContext);
      const concurrencyCells = await measureDashboardLadder(dashboardContext, lifecycle.references, ladder);
      const statements = process.env.GYMTRACK_PERF_PLANS === '0' ? {} : await measureDashboardStatements(harness.admin, harness.database, scale.warmRuns);
      const financialContention = await measureContention(harness);
      const acceptanceFailures = [
        ...dashboardAcceptanceFailures(lifecycle, concurrencyCells, statements),
        ...Object.entries(financialContention).flatMap(([name, result]) => (result.errors > 0 ? [`financial contention ${name}: ${result.errors} errors`] : [])),
      ];
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        anchor: anchor.toISOString(),
        definitions: {
          cold: 'first call per scenario on a freshly constructed DatabaseService with one sequential request, including connection establishment and first plan',
          warm: `${scale.warmupRuns} discarded warmup runs then ${scale.warmRuns} measured runs on one warm pool (maximum 4 connections)`,
          contention: `${scale.concurrency} concurrent identical reads per round across ${scale.warmRuns} rounds on the maximum-4 pool`,
          dataset: 'pure function of scale and anchor; no random() and no now() in fixture values',
        },
        scale,
        server: await serverFacts(harness),
        host: {
          cpus: cpus().length,
          total_memory_mib: Math.round(totalmem() / (1024 * 1024)),
          load_average: loadavg().map((value) => Math.round(value * 100) / 100),
          start: hostStart,
          end: hostState(),
        },
        dataset: counts,
        seed_ms: seeded,
        measurements: await measureWarm(harness),
        dashboard: lifecycle,
        dashboard_concurrency: concurrencyCells,
        dashboard_acceptance: { mode, passed: acceptanceFailures.length === 0, failures: acceptanceFailures },
        cold: await measureCold(harness),
        contention: financialContention,
        drivers: process.env.GYMTRACK_PERF_DRIVERS === '0' ? {} : await compareDrivers(harness, scale),
        plans: process.env.GYMTRACK_PERF_PLANS === '0' ? {} : await explainPlans(harness),
        dashboard_statements: statements,
        write_plans: process.env.GYMTRACK_PERF_PLANS === '0' ? {} : await measureRegisterWrites(harness),
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      expect(Object.keys(report.measurements)).toHaveLength(scenarios.length);
      for (const name of Object.keys(report.cold)) {
        expect(report.cold[name as keyof typeof report.cold].cold_ms).toBeGreaterThan(0);
      }
      expect(Number(report.dataset.members)).toBeGreaterThanOrEqual(scale.members);
      expect(Object.entries(report.plans).filter(([, plan]) => plan.plans_truncated).map(([name]) => name)).toEqual([]);
      if (acceptanceFailures.length > 0) {
        process.stderr.write(`DASHBOARD ACCEPTANCE FAILED (${mode} mode)\n${acceptanceFailures.map((failure) => `  ${failure}`).join('\n')}\n`);
        if (mode === 'acceptance') expect(acceptanceFailures).toEqual([]);
      }
      for (const measurement of Object.values(report.measurements)) {
        expect((measurement as { warm: { samples: number } }).warm.samples).toBe(scale.warmRuns);
      }
    } finally {
      await harness.close();
    }
  });
});
