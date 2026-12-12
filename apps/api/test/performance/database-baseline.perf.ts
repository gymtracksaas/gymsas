import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, loadavg, totalmem } from 'node:os';
import { dirname, join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

/**
 * Deterministic measurement harness for the shared API/database baseline (#123).
 *
 * The dataset is a pure function of the requested scale and one fixed anchor
 * instant: no `random()`, no `now()` and no wall-clock default. Two revisions
 * therefore measure the same rows, the same date distribution and the same
 * collector/site split. Set `GYMTRACK_PERF_ANCHOR` only to reproduce an older
 * capture, and always report it with the results.
 */
const anchor = new Date(process.env.GYMTRACK_PERF_ANCHOR ?? '2026-12-12T12:00:00.000Z');
if (Number.isNaN(anchor.getTime())) throw new Error('GYMTRACK_PERF_ANCHOR must be an ISO instant');

const scale = {
  members: positive('GYMTRACK_PERF_MEMBERS', 10_000),
  payments: positive('GYMTRACK_PERF_PAYMENTS', 100_000),
  warmRuns: positive('GYMTRACK_PERF_WARM_RUNS', 15),
  warmupRuns: positive('GYMTRACK_PERF_WARMUP_RUNS', 3),
  concurrency: positive('GYMTRACK_PERF_CONCURRENCY', 8),
};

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

/**
 * Mirrors `pg_temp.perf_uuid` below: a deterministic RFC 4122-shaped UUID so
 * the value also passes the API's strict UUID input validation.
 */
function deterministicId(seed: string): string {
  const hex = createHash('md5').update(seed).digest('hex');
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-4${hex.slice(13, 16)}-a${hex.slice(17, 20)}-${hex.slice(20)}`;
}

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
      limit: 25, offset: 0, recordedByAuthUserId: atlasManager, receivedFrom: '2026-01-01', receivedTo: '2026-12-31',
    }) },
  { name: 'ledger.owner.state', note: 'period state filter before pagination',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0, state: 'unpaid' }) },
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

function percentile(sorted: number[], quantile: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1);
  return roundMs(sorted[Math.max(0, index)]);
}

function roundMs(value: number): number {
  return Math.round(value * 100) / 100;
}

function summary(values: number[]) {
  if (values.length === 0) return { samples: 0, p50_ms: null, p95_ms: null, max_ms: null };
  const sorted = [...values].sort((left, right) => left - right);
  return {
    samples: sorted.length,
    p50_ms: percentile(sorted, 0.5),
    p95_ms: percentile(sorted, 0.95),
    max_ms: roundMs(sorted[sorted.length - 1]),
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
          - ((g % 730) || ' days')::interval
          + ((g % 24) || ' hours')::interval
          - ((g % 60) || ' minutes')::interval AS received_at,
        (ARRAY[${atlasOwner}::uuid, ${atlasManager}::uuid, ${dualUser}::uuid])[1 + (g % 3)] AS collector,
        g, g / (SELECT count(*) FROM perf_memberships) AS slot
      FROM generate_series(1, ${scale.payments}) g
      JOIN perf_memberships m ON m.n = 1 + (g % (SELECT count(*) FROM perf_memberships))`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT period_id, ${atlas}, site_id, customer_id, membership_id, date '2020-01-01' + 31 * slot::int,
        date '2020-01-01' + 31 * slot::int + 31, date '2020-01-01' + 31 * slot::int, 25000, 'expected'
      FROM perf_payments`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT payment_id, ${atlas}, period_id, 25000, received_at, received_at, collector, site_id FROM perf_payments`;
    await sql`INSERT INTO app.period_settlements(organization_id, membership_period_id, payment_id)
      SELECT ${atlas}, period_id, payment_id FROM perf_payments`;
    await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      SELECT ${atlas}, payment_id, ${atlasOwner}, 'perf reversal',
        CASE WHEN g % 300 = 0
          THEN ${anchorIso}::timestamptz - ((g % 6) || ' days')::interval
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
  const scenariosUnderLoad = ['summary.owner', 'ledger.owner.first_page'];
  const results: Record<string, unknown> = {};
  try {
    for (const name of scenariosUnderLoad) {
      const scenario = scenarios.find((candidate) => candidate.name === name);
      if (!scenario) throw new Error(`Unknown contention scenario ${name}`);
      for (let run = 0; run < scale.warmupRuns; run += 1) await scenario.run(service);
      counter.take();
      const wall: number[] = [];
      const phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
      let errors = 0;
      let statements = 0;
      let transactions = 0;
      for (let round = 0; round < scale.warmRuns; round += 1) {
        const started = performance.now();
        const settled = await Promise.allSettled(
          Array.from({ length: scale.concurrency }, () => scenario.run(service)),
        );
        wall.push(performance.now() - started);
        errors += settled.filter((result) => result.status === 'rejected').length;
        const counted = counter.take();
        statements += counted.statements;
        transactions += counted.transactions;
        for (const phase of ['admission', 'acquire', 'finish'] as const) phases[phase].push(...counted.phases[phase]);
      }
      const totalSeconds = wall.reduce((sum, value) => sum + value, 0) / 1000;
      const completed = scale.concurrency * scale.warmRuns;
      results[name] = {
        concurrency: scale.concurrency,
        samples: completed,
        errors,
        round: summary(wall),
        throughput_per_s: totalSeconds > 0 ? Math.round((completed / totalSeconds) * 100) / 100 : null,
        statements_per_read: Math.round((statements / completed) * 100) / 100,
        transactions_per_read: Math.round((transactions / completed) * 100) / 100,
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

async function explainPlans(harness: CustomerPostgresHarness) {
  const { admin } = harness;
  const [{ data_directory: dataDirectory }] = await admin<{ data_directory: string }[]>`SHOW data_directory`;
  const log = join(dirname(dataDirectory), 'server.log');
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
  }> = {};
  try {
    const service = new FinancialReadService(database, RbacRolloutState.disabled());
    for (const scenario of scenarios) {
      await scenario.run(service);
      const before = readFileSync(log, 'utf8').length;
      const started = performance.now();
      await scenario.run(service);
      const wall = performance.now() - started;
      const entries = readFileSync(log, 'utf8').slice(before).split(/\n(?=\S+ \S+ \S+ \[\d+\] LOG:)/)
        .map((entry) => ({ entry, duration: Number(/duration: ([\d.]+) ms/.exec(entry)?.[1] ?? 0) }))
        .filter(({ duration }) => duration > 0);
      const slowest = [...entries].sort((left, right) => right.duration - left.duration)[0];
      // auto_explain with log_analyze prints per-node `actual time` but no
      // summary timing lines. The first node is the plan root, so its end time
      // is the executor time; planning is the logged statement duration minus
      // that. Buffers appear per node plus a final plan-wide line, so only the
      // last line is the statement total and the node lines are not added again.
      let planning = 0;
      let execution = 0;
      const buffers: Record<string, number> = {};
      for (const { entry, duration } of entries) {
        const executor = Number(/actual time=[\d.]+\.\.([\d.]+)/.exec(entry)?.[1] ?? 0);
        execution += executor;
        planning += Math.max(0, duration - executor);
        const totals = [...entry.matchAll(/Buffers: shared ([^\n]*)/g)].at(-1);
        if (!totals) continue;
        for (const part of totals[1].split(/\s+/)) {
          const [key, raw] = part.split('=');
          if (!raw || !/^(?:hit|read|dirtied|written)$/.test(key)) continue;
          buffers[key] = (buffers[key] ?? 0) + Number(raw);
        }
      }
      plans[scenario.name] = {
        wall_ms: roundMs(wall),
        statements: entries.length,
        planning_ms: roundMs(planning),
        execution_ms: roundMs(execution),
        buffers,
        slowest_plan: (slowest?.entry ?? '').slice(0, 4_000),
      };
    }
  } finally {
    await database.onModuleDestroy();
    await admin.unsafe(`ALTER ROLE gymtrack_runtime RESET ALL`);
  }
  return plans;
}

describe('database performance baseline', () => {
  it('measures representative financial reads on a deterministic seeded dataset', async () => {
    const harness = await startCustomerPostgres({ isolation: 'cluster' });
    try {
      const seedStarted = performance.now();
      await seed(harness.admin);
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
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        anchor: anchor.toISOString(),
        definitions: {
          cold: 'first call per scenario on a freshly constructed DatabaseService maximum of 1 connection, including connection establishment and first plan',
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
        },
        dataset: counts,
        seed_ms: seeded,
        measurements: await measureWarm(harness),
        cold: await measureCold(harness),
        contention: await measureContention(harness),
        plans: process.env.GYMTRACK_PERF_PLANS === '0' ? {} : await explainPlans(harness),
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      expect(Object.keys(report.measurements)).toHaveLength(scenarios.length);
      for (const name of Object.keys(report.cold)) {
        expect(report.cold[name as keyof typeof report.cold].cold_ms).toBeGreaterThan(0);
      }
      expect(Number(report.dataset.members)).toBeGreaterThanOrEqual(scale.members);
      for (const measurement of Object.values(report.measurements)) {
        expect((measurement as { warm: { samples: number } }).warm.samples).toBe(scale.warmRuns);
      }
    } finally {
      await harness.close();
    }
  });
});
