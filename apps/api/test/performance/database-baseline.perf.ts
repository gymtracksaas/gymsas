import { readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';

import { ConfigService } from '@nestjs/config';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DatabaseService } from '../../src/database/database.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const scale = {
  members: Number(process.env.GYMTRACK_PERF_MEMBERS ?? 10_000),
  payments: Number(process.env.GYMTRACK_PERF_PAYMENTS ?? 100_000),
  warmRuns: Number(process.env.GYMTRACK_PERF_WARM_RUNS ?? 15),
};

const { atlas, atlasOwner, atlasManager, dualUser, atlasOne, atlasTwo } = customerFixture;
const owner: AuthenticatedUser = { id: atlasOwner };
const manager: AuthenticatedUser = { id: atlasManager };

type Scenario = { name: string; run: (service: FinancialReadService) => Promise<unknown> };

const scenarios: Scenario[] = [
  { name: 'summary.owner', run: (service) => service.summary(owner, atlas) },
  { name: 'ledger.owner.first_page', run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0 }) },
  { name: 'ledger.owner.deep_page', run: (service) => service.payments(owner, atlas, { limit: 25, offset: 5_000 }) },
  {
    name: 'ledger.owner.collector_and_dates',
    run: (service) => service.payments(owner, atlas, {
      limit: 25, offset: 0, recordedByAuthUserId: atlasManager, receivedFrom: '2026-01-01', receivedTo: '2026-12-31',
    }),
  },
  { name: 'ledger.manager_site.first_page', run: (service) => service.payments(manager, atlas, { limit: 25, offset: 0 }) },
];

function statementCounter() {
  let statements = 0;
  let transactions = 0;
  const runtime: TelemetryRuntime = {
    reportUnexpectedError: () => undefined,
    traceDatabaseOperation: async (operation, work) => {
      if (operation === 'identity_read' || operation === 'identity_write') transactions += 1;
      return work(() => undefined);
    },
    countDatabaseStatement: () => {
      statements += 1;
    },
  };
  return {
    runtime,
    take() {
      const counted = { statements, transactions };
      statements = 0;
      transactions = 0;
      return counted;
    },
  };
}

function percentile(sorted: number[], quantile: number): number {
  const index = Math.min(sorted.length - 1, Math.ceil(quantile * sorted.length) - 1);
  return Math.round(sorted[Math.max(0, index)] * 100) / 100;
}

async function seed(admin: CustomerPostgresHarness['admin']) {
  await admin.begin(async (sql) => {
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, status)
      SELECT gen_random_uuid(), ${atlas}, CASE WHEN n % 2 = 0 THEN ${atlasOne}::uuid ELSE ${atlasTwo}::uuid END,
        'Perf', 'Member ' || n, 'active'
      FROM generate_series(1, ${scale.members}) n`;
    await sql`INSERT INTO app.memberships(id, organization_id, site_id, customer_id, membership_plan_id, start_date, end_date, status,
        price_minor, interval_months, currency, calendar_rule_id)
      SELECT gen_random_uuid(), organization_id, site_id, id, ${id(60)}::uuid,
        current_date - 400, current_date + (random() * 60)::int - 20, 'active', 25000, 1, 'MAD', 'calendar_anniversary_v1'
      FROM app.customers WHERE organization_id = ${atlas} AND last_name LIKE 'Member %'`;
    await sql`CREATE TEMP TABLE perf_memberships ON COMMIT DROP AS
      SELECT row_number() OVER (ORDER BY id) AS n, id, site_id, customer_id
      FROM app.memberships WHERE organization_id = ${atlas}`;
    await sql`CREATE TEMP TABLE perf_payments ON COMMIT DROP AS
      SELECT gen_random_uuid() AS period_id, gen_random_uuid() AS payment_id, m.id AS membership_id,
        m.site_id, m.customer_id, now() - (random() * interval '730 days') AS received_at,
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
        CASE WHEN g % 300 = 0 THEN now() - (random() * interval '6 days')
          ELSE least(now(), received_at + random() * interval '20 days') END
      FROM perf_payments WHERE g % 33 = 0`;
  });
  const extra = process.env.GYMTRACK_PERF_EXTRA_SQL;
  if (extra) await admin.unsafe(readFileSync(extra, 'utf8'));
  await admin`ANALYZE`;
}

async function measure(database: DatabaseService) {
  const counter = statementCounter();
  const service = new FinancialReadService(database, RbacRolloutState.disabled());
  setActiveTelemetryRuntime(counter.runtime);
  const results: Record<string, unknown> = {};
  try {
    for (const scenario of scenarios) {
      const coldStarted = performance.now();
      await scenario.run(service);
      const cold = performance.now() - coldStarted;
      const work = counter.take();
      const warm: number[] = [];
      for (let run = 0; run < scale.warmRuns; run += 1) {
        const started = performance.now();
        await scenario.run(service);
        warm.push(performance.now() - started);
      }
      counter.take();
      warm.sort((left, right) => left - right);
      results[scenario.name] = {
        cold_ms: Math.round(cold * 100) / 100,
        warm_p50_ms: percentile(warm, 0.5),
        warm_p95_ms: percentile(warm, 0.95),
        transactions: work.transactions,
        statements: work.statements,
      };
    }
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
  return results;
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
  const database = new DatabaseService(new ConfigService({
    DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
  }));
  const plans: Record<string, { wall_ms: number; executor_ms: number; statements: number; slowest_plan: string }> = {};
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
      plans[scenario.name] = {
        wall_ms: Math.round(wall * 100) / 100,
        executor_ms: Math.round(entries.reduce((sum, { duration }) => sum + duration, 0) * 100) / 100,
        statements: entries.length,
        slowest_plan: slowest?.entry ?? '',
      };
    }
  } finally {
    await database.onModuleDestroy();
    await admin.unsafe(`ALTER ROLE gymtrack_runtime RESET ALL`);
  }
  return plans;
}

describe('database performance baseline', () => {
  it('measures financial reads on a seeded dataset', async () => {
    const harness = await startCustomerPostgres({ isolation: 'cluster' });
    try {
      const seedStarted = performance.now();
      await seed(harness.admin);
      const seeded = Math.round(performance.now() - seedStarted);
      const [counts] = await harness.admin<{ payments: string; reversals: string; members: string }[]>`
        SELECT (SELECT count(*) FROM app.payments) AS payments,
          (SELECT count(*) FROM app.payment_reversals) AS reversals,
          (SELECT count(*) FROM app.customers) AS members`;
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        scale,
        dataset: counts,
        seed_ms: seeded,
        measurements: await measure(harness.database),
        plans: process.env.GYMTRACK_PERF_PLANS === '0' ? {} : await explainPlans(harness),
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      expect(Object.keys(report.measurements)).toHaveLength(scenarios.length);
    } finally {
      await harness.close();
    }
  });
});
