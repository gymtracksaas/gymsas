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
} from './dashboard-scenarios.js';
import { parsePerfConfig } from './perf-config.js';
import { clockCrossings, extraSqlFingerprint, runProvenance, siteClock } from './perf-provenance.js';
import { perfAnchor, runtimeDatabase } from './perf-support.js';
import {
  rebuildDashboardCashProjection,
  seedPayments,
  seedTinyPayments,
  waitForSafeLocalTime,
} from './perf-seed.js';
import { datasetFacts, profileDistributionFailures, profiles } from './dashboard-dataset.js';
import { compareSummary, loadSummaryOracle } from './dashboard-oracle.js';
import {
  anchorDate,
  explainLedgerPlans,
  hostDetails,
  measureIncidentLedger,
  measureLedgerRecovery,
  measureMixedConcurrency,
  measureScalableLedger,
  verifyIncidentFixtureFrozen,
  type FinancialContext,
} from './ledger-benchmark.js';
import { compareLedgerPage, seedLedgerFixtures } from './ledger-fixture.js';
import { loadLedgerOracle } from './ledger-oracle.js';
import { compactPlan, deterministicId, hostState, roundMs, summary } from './perf-stats.js';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { resolveScope } from '../../src/customer-domain/scope/customer-scope.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { RegisterAndCollectService } from '../../src/members/register-and-collect.service.js';
import { newVerifier } from '../../src/payments/cash-code.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { bindStaffAdminScope } from '../../src/staff/staff-scope.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import {
  allSummaryRowCandidates,
  comparedSummaryRowCandidates,
  installInvokerSummaryCandidate,
  type AnySummaryRowCandidate,
} from '../support/cash-summary-candidates.js';
import { customerFixture, id, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';

const anchor = perfAnchor();

const config = parsePerfConfig(process.env);
const { scale, ladder, mode } = config;

const { atlas, atlasOwner, atlasManager, dualUser, atlasOne } = customerFixture;
const owner: AuthenticatedUser = { id: atlasOwner };
const manager: AuthenticatedUser = { id: atlasManager };

const firstPeriodId = deterministicId('perf-period:1');
const anchorFrom30 = anchorDate(anchor, -30);
const anchorTo10 = anchorDate(anchor, -10);

type Scenario = { name: string; note: string; run: (service: FinancialReadService, database: DatabaseService) => Promise<unknown> };

function candidateSummaryRows(database: DatabaseService, actor: AuthenticatedUser, candidate: AnySummaryRowCandidate) {
  return new CredentialGateService(database).withAllowedIdentityRead(actor, async (tx) => {
    const scope = await resolveScope(tx, actor.id, atlas);
    if (scope.role === 'owner') await bindStaffAdminScope(tx, scope);
    return allSummaryRowCandidates[candidate](tx, scope);
  }, undefined, undefined, 'heavy');
}

const summaryCandidateScenarios: Scenario[] = (['legacy', ...comparedSummaryRowCandidates] as const).flatMap((candidate) => [
  { name: `summary.owner.rows.${candidate}`, note: `#214 ${candidate} summary rows for the Owner over the same gated read`,
    run: (_service: FinancialReadService, database: DatabaseService) => candidateSummaryRows(database, owner, candidate) },
  { name: `summary.manager.rows.${candidate}`, note: `#214 ${candidate} summary rows for the site-assigned Manager`,
    run: (_service: FinancialReadService, database: DatabaseService) => candidateSummaryRows(database, manager, candidate) },
]);

const scenarios: Scenario[] = [
  { name: 'summary.owner', note: 'recent receipts plus historical zero groups for every collector/site pair',
    run: (service) => service.summary(owner, atlas) },
  ...summaryCandidateScenarios,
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
  { name: 'ledger.owner.date_from_only', note: 'owner lower date bound only (web ledger view)',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0, receivedFrom: anchorFrom30, view: 'ledger' }) },
  { name: 'ledger.owner.date_to_only', note: 'owner upper date bound only (web ledger view)',
    run: (service) => service.payments(owner, atlas, { limit: 25, offset: 0, receivedTo: anchorTo10, view: 'ledger' }) },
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

async function applyExtraSql(admin: CustomerPostgresHarness['admin']) {
  const extra = process.env.GYMTRACK_PERF_EXTRA_SQL;
  if (extra) await admin.unsafe(readFileSync(extra, 'utf8'));
}

async function seed(admin: CustomerPostgresHarness['admin']) {
  await seedPayments(admin, anchor, scale);
  await seedLedgerFixtures(admin);
  await applyExtraSql(admin);
  await rebuildDashboardCashProjection(admin);
  await admin`ANALYZE`;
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
      await scenario.run(service, database);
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
      for (let run = 0; run < scale.warmupRuns; run += 1) await scenario.run(service, harness.database);
      counter.take();
      const wall: number[] = [];
      const phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
      let statements = 0;
      let transactions = 0;
      for (let run = 0; run < scale.warmRuns; run += 1) {
        const started = performance.now();
        await scenario.run(service, harness.database);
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

async function measureContention(harness: CustomerPostgresHarness, mode: 'acceptance' | 'stress') {
  const counter = timedTelemetry();
  const service = new FinancialReadService(harness.database, RbacRolloutState.disabled());
  setActiveTelemetryRuntime(counter.runtime);
  const scenariosUnderLoad = [
    'summary.owner', 'ledger.owner.first_page', 'ledger.two_gyms',
    'ledger.owner.date_from_only', 'ledger.owner.date_to_only',
  ];
  const results: Record<string, { errors: number; failures: string[] } & Record<string, unknown>> = {};
  try {
    const summaryOracle = await loadSummaryOracle(harness.admin, atlas, null);
    const ledgerOracles = {
      'ledger.owner.first_page': await loadLedgerOracle(harness.admin, {
        organizationId: atlas, visibleSiteIds: null, limit: 25, offset: 0,
      }),
      'ledger.owner.date_from_only': await loadLedgerOracle(harness.admin, {
        organizationId: atlas, visibleSiteIds: null, limit: 25, offset: 0, receivedFrom: anchorFrom30,
      }),
      'ledger.owner.date_to_only': await loadLedgerOracle(harness.admin, {
        organizationId: atlas, visibleSiteIds: null, limit: 25, offset: 0, receivedTo: anchorTo10,
      }),
      twoGymsAtlas: await loadLedgerOracle(harness.admin, {
        organizationId: atlas, visibleSiteIds: [atlasOne], limit: 25, offset: 0,
      }),
      twoGymsRif: await loadLedgerOracle(harness.admin, {
        organizationId: customerFixture.rif, visibleSiteIds: [customerFixture.rifOnly], limit: 25, offset: 0,
      }),
    } as const;
    for (const name of scenariosUnderLoad) {
      const scenario = scenarios.find((candidate) => candidate.name === name);
      const mismatches: string[] = [];
      const read = async (index: number) => {
        if (name === 'ledger.two_gyms') {
          const foreign = index % 2 === 1;
          const value = await service.payments(
            { id: dualUser }, foreign ? customerFixture.rif : atlas, { limit: 25, offset: 0 },
          );
          return compareLedgerPage(value, foreign ? ledgerOracles.twoGymsRif : ledgerOracles.twoGymsAtlas);
        }
        if (!scenario) throw new Error(`Unknown contention scenario ${name}`);
        const value = await scenario.run(service, harness.database);
        if (name === 'summary.owner') {
          return compareSummary(value as Parameters<typeof compareSummary>[0], summaryOracle);
        }
        const oracle = ledgerOracles[name as keyof typeof ledgerOracles];
        if (!oracle) return [];
        return compareLedgerPage(value, oracle);
      };
      const warmup = { attempted: 0, failed: 0, degraded: 0 };
      for (let run = 0; run < scale.warmupRuns; run += 1) {
        warmup.attempted += 1;
        try {
          const warmupMismatches = await read(run);
          if (warmupMismatches.length === 0) continue;
          warmup.degraded += 1;
          mismatches.push(`${name}: warm-up ${run}: ${warmupMismatches[0]}`);
        } catch (error) {
          warmup.failed += 1;
          mismatches.push(`${name}: warm-up ${run} failed (${error instanceof Error ? error.name : 'unknown'})`);
        }
        if (mode === 'acceptance') break;
      }
      counter.take();
      const wall: number[] = [];
      const latencies: number[] = [];
      const phases: Record<Phase, number[]> = { admission: [], acquire: [], finish: [] };
      let errors = 0;
      let degraded = 0;
      let completedCorrectly = 0;
      let statements = 0;
      let transactions = 0;
      let stopped = mode === 'acceptance' && (warmup.failed > 0 || warmup.degraded > 0);
      for (let round = 0; !stopped && round < scale.warmRuns; round += 1) {
        const started = performance.now();
        const settled = await Promise.all(
          Array.from({ length: scale.concurrency }, async (_, index) => {
            const attemptStarted = performance.now();
            try {
              const attemptMismatches = await read(index);
              latencies.push(performance.now() - attemptStarted);
              if (attemptMismatches.length > 0) {
                degraded += 1;
                mismatches.push(...attemptMismatches.slice(0, 1).map((entry) => `${name}: ${entry}`));
                return 'degraded';
              }
              completedCorrectly += 1;
              return 'correct';
            } catch (error) {
              latencies.push(performance.now() - attemptStarted);
              errors += 1;
              mismatches.push(`${name}: request failed (${error instanceof Error ? error.name : 'unknown'})`);
              return 'failed';
            }
          }),
        );
        wall.push(performance.now() - started);
        if (settled.some((entry) => entry !== 'correct')) {
          if (mode === 'acceptance') stopped = true;
        }
        const counted = counter.take();
        statements += counted.statements;
        transactions += counted.transactions;
        for (const phase of ['admission', 'acquire', 'finish'] as const) phases[phase].push(...counted.phases[phase]);
        if (stopped) break;
      }
      const totalSeconds = wall.reduce((sum, value) => sum + value, 0) / 1000;
      const attempts = latencies.length;
      const completed = completedCorrectly + degraded;
      results[name] = {
        warmup,
        concurrency: scale.concurrency,
        samples: attempts,
        attempted: attempts,
        successful: completed,
        completed_correctly: completedCorrectly,
        degraded,
        failed: errors,
        mismatches: degraded,
        failure_rate: attempts > 0 ? errors / attempts : 0,
        attempted_per_s: totalSeconds > 0 ? Math.round((attempts / totalSeconds) * 100) / 100 : null,
        errors,
        round: summary(wall),
        attempt: summary(latencies),
        throughput_per_s: totalSeconds > 0 ? Math.round((completedCorrectly / totalSeconds) * 100) / 100 : null,
        statements_per_attempt: attempts > 0 ? Math.round((statements / attempts) * 100) / 100 : null,
        transactions_per_attempt: attempts > 0 ? Math.round((transactions / attempts) * 100) / 100 : null,
        admission: summary(phases.admission),
        acquire: summary(phases.acquire),
        finish: summary(phases.finish),
        failures: [...new Set(mismatches)].slice(0, 8),
      };
      if (stopped) break;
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
    run: (database) => scenario.run(new FinancialReadService(database, RbacRolloutState.disabled()), database),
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
    const plansEnabled = process.env.GYMTRACK_PERF_PLANS !== '0';
    const harness = await startCustomerPostgres({
      isolation: 'cluster', runtimeConnections: 4, observer: true, trackPlanning: plansEnabled,
    });
    try {
      if (plansEnabled) await harness.admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
      await installInvokerSummaryCandidate(harness.admin);
      await waitForSafeLocalTime(harness.admin);
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (config.profile !== undefined) {
        const profileName = config.profile;
        const profile = profiles[profileName];
        const hostStart = hostState();
        const hostStartDetails = hostDetails();
        const clockStart = await siteClock(harness.admin);
        const seedStarted = performance.now();
        const [referenceRow] = await harness.admin<{ now: Date }[]>`SELECT now() AS now`;
        const reference = referenceRow?.now ?? perfAnchor();
        if (profileName === 'tiny') await seedTinyPayments(harness.admin);
        else await seedPayments(harness.admin, reference, { members: profile.members, payments: profile.payments }, profile.windowShare);
        await seedDashboardActors(harness.admin, reference);
        await seedLedgerFixtures(harness.admin);
        await applyExtraSql(harness.admin);
        await rebuildDashboardCashProjection(harness.admin);
        await harness.admin`ANALYZE`;
        const seeded = Math.round(performance.now() - seedStarted);
        const facts = await datasetFacts(harness.admin);
        const distribution = profileDistributionFailures(profileName, profile, facts);
        const context: FinancialContext = {
          admin: harness.admin,
          observer: harness.observer!,
          database: harness.database,
          freshDatabase: () => runtimeDatabase(harness),
          scale: { warmRuns: config.scale.warmRuns, warmupRuns: config.scale.warmupRuns, concurrency: config.scale.concurrency },
          mode: config.mode,
          statistics: plansEnabled,
          anchor: reference,
        };
        const incident = await measureIncidentLedger(context);
        const scalable = await measureScalableLedger(context);
        const mixed = await measureMixedConcurrency(context);
        const recovery = await measureLedgerRecovery(context);
        const explain = plansEnabled ? await explainLedgerPlans(context) : {};
        const clockEnd = await siteClock(harness.admin);
        const failures = [
          ...distribution.map((failure) => `dataset: ${failure}`),
          ...clockCrossings(clockStart, clockEnd),
          ...incident.failures,
          ...scalable.failures,
          ...mixed.failures,
          ...recovery.failures,
        ];
        const report = {
          revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
          profile: profileName,
          profile_definition: profile,
          provenance: await runProvenance(harness.admin, {
            mode: config.mode, profile: profileName, plans: plansEnabled,
            extra_sql: extraSqlFingerprint(process.env.GYMTRACK_PERF_EXTRA_SQL),
          }),
          scale: { ...config.scale, members: profile.members, payments: profile.payments },
          dataset_facts: facts,
          dataset_distribution_failures: distribution,
          seed_ms: seeded,
          host: {
            cpus: cpus().length,
            total_memory_mib: Math.round(totalmem() / (1024 * 1024)),
            start: hostStart,
            end: hostState(),
            start_details: hostStartDetails,
            end_details: hostDetails(),
          },
          site_clock: { start: clockStart, end: clockEnd },
          ledger_incident: incident,
          ledger_scalable: scalable,
          ledger_concurrency: mixed,
          ledger_recovery: recovery,
          ledger_explain: explain,
          ledger_acceptance: { mode: config.mode, passed: failures.length === 0, failures },
        };
        if (output) writeFileSync(`${output}.financial.json`, `${JSON.stringify(report, null, 2)}\n`);
        if (failures.length > 0) {
          process.stderr.write(`LEDGER ACCEPTANCE FAILED (${config.mode} mode)\n${failures.map((failure) => `  ${failure}`).join('\n')}\n`);
          if (config.mode === 'acceptance') expect(failures).toEqual([]);
        }
        expect(incident.fixture.count).toBe(11);
        expect(incident.fixture.frozen_after.observed).toBe(11);
        expect(Object.keys(scalable.cases).length).toBe(11);
        expect(mixed.attempts).toBeGreaterThan(0);
        return;
      }
      const hostStart = hostState();
      const hostStartDetails = hostDetails();
      const clockStart = await siteClock(harness.admin);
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
      const facts = await datasetFacts(harness.admin);
      const distribution = profileDistributionFailures('baseline', { members: scale.members, payments: scale.payments, windowShare: undefined }, facts, { checkWindow: false });
      const dashboardContext = {
        admin: harness.admin,
        database: harness.database,
        freshDatabase: () => runtimeDatabase(harness),
        dataset: `members=${scale.members},payments=${scale.payments}`,
        scale,
        statistics: plansEnabled,
      };
      const lifecycle = await measureDashboardLifecycle(dashboardContext);
      const concurrencyCells = await measureDashboardLadder(dashboardContext, lifecycle.references, ladder);
      const statements = plansEnabled ? await measureDashboardStatements(harness.admin, harness.database, scale.warmRuns) : {};
      const financialContention = await measureContention(harness, mode);
      const measurements = await measureWarm(harness);
      const cold = await measureCold(harness);
      const drivers = process.env.GYMTRACK_PERF_DRIVERS === '0' ? null : await compareDrivers(harness, scale, (evidence) => {
        const revision = process.env.GYMTRACK_PERF_REVISION;
        const report = {
          status: 'failed',
          revision: revision && /^[a-f0-9]{7,64}$/i.test(revision) ? revision : null,
          anchor: anchor.toISOString(),
          mode,
          drivers: evidence,
        };
        const json = `${JSON.stringify(report, null, 2)}\n`;
        if (!output) {
          process.stderr.write(json);
          return;
        }
        try {
          writeFileSync(`${output}.drivers.failure.json`, json);
        } catch {
          process.stderr.write(`Could not write the driver-comparison failure artifact. Evidence follows.\n${json}`);
          throw new Error('Driver comparison failed and its failure artifact could not be written');
        }
      });
      const plans = plansEnabled ? await explainPlans(harness) : {};
      const financialContext: FinancialContext = {
        admin: harness.admin,
        observer: harness.observer!,
        database: harness.database,
        freshDatabase: () => runtimeDatabase(harness),
        scale: { warmRuns: scale.warmRuns, warmupRuns: scale.warmupRuns, concurrency: scale.concurrency },
        mode,
        statistics: plansEnabled,
        anchor,
      };
      const ledgerIncident = await measureIncidentLedger(financialContext);
      const ledgerScalable = await measureScalableLedger(financialContext);
      const ledgerConcurrency = await measureMixedConcurrency(financialContext);
      const ledgerRecovery = await measureLedgerRecovery(financialContext);
      const ledgerExplain = plansEnabled ? await explainLedgerPlans(financialContext) : {};
      const writePlans = plansEnabled ? await measureRegisterWrites(harness) : {};
      const frozenAfterWrites = await verifyIncidentFixtureFrozen(harness.admin);
      const ledgerFailures = [
        ...(frozenAfterWrites.observed === frozenAfterWrites.expected && frozenAfterWrites.mismatches.length === 0
          ? []
          : [`ledger: incident fixture moved after later writes (${frozenAfterWrites.mismatches.join('; ') || `${frozenAfterWrites.observed} rows`})`]),
        ...ledgerIncident.failures,
        ...ledgerScalable.failures,
        ...ledgerConcurrency.failures,
        ...ledgerRecovery.failures,
      ];
      const clockEnd = await siteClock(harness.admin);
      const acceptanceFailures = [
        ...distribution.map((failure) => `dataset: ${failure}`),
        ...clockCrossings(clockStart, clockEnd),
        ...dashboardAcceptanceFailures(lifecycle, concurrencyCells, statements, { warmRuns: scale.warmRuns, ladder, statements: plansEnabled }),
        ...Object.entries(financialContention).flatMap(([name, result]) => result.failures.map((failure) => `financial contention ${name}: ${failure}`)),
        ...ledgerFailures,
      ];
      if (drivers && !drivers.acceptance.passed) {
        acceptanceFailures.push(...drivers.acceptance.failures.map((failure) => `drivers: ${failure}`));
      }
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        anchor: anchor.toISOString(),
        definitions: {
          cold: 'first call per scenario on a freshly constructed DatabaseService with one sequential request, including connection establishment and first plan',
          warm: `${scale.warmupRuns} discarded warmup runs then ${scale.warmRuns} measured runs on one warm pool (maximum 4 connections)`,
          contention: `${scale.concurrency} concurrent reads per round across ${scale.warmRuns} rounds on the maximum-4 pool`,
          ledger: 'per-attempt latency measured separately from batch duration; oracle-validated rows, order, flags and date semantics',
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
          start_details: hostStartDetails,
          end_details: hostDetails(),
        },
        dataset: counts,
        dataset_facts: facts,
        provenance: await runProvenance(harness.admin, { mode, scale, ladder, plans: plansEnabled, extra_sql: extraSqlFingerprint(process.env.GYMTRACK_PERF_EXTRA_SQL) }),
        site_clock: { start: clockStart, end: clockEnd },
        seed_ms: seeded,
        measurements,
        dashboard: lifecycle,
        dashboard_concurrency: concurrencyCells,
        dashboard_acceptance: { mode, passed: acceptanceFailures.length === 0, failures: acceptanceFailures },
        cold,
        contention: financialContention,
        drivers: drivers ?? {},
        plans,
        ledger: {
          incident: ledgerIncident,
          scalable: ledgerScalable,
          concurrency: ledgerConcurrency,
          recovery: ledgerRecovery,
          explain: ledgerExplain,
          frozen_after_writes: frozenAfterWrites,
        },
        dashboard_statements: statements,
        write_plans: writePlans,
      };
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      if (acceptanceFailures.length > 0) {
        process.stderr.write(`PERFORMANCE ACCEPTANCE FAILED (${mode} mode)\n${acceptanceFailures.map((failure) => `  ${failure}`).join('\n')}\n`);
        if (mode === 'acceptance') expect(acceptanceFailures).toEqual([]);
      }
      expect(Object.keys(report.measurements)).toHaveLength(scenarios.length);
      for (const name of Object.keys(report.cold)) {
        expect(report.cold[name as keyof typeof report.cold].cold_ms).toBeGreaterThan(0);
      }
      expect(Number(report.dataset.members)).toBeGreaterThanOrEqual(scale.members);
      expect(Object.entries(report.plans).filter(([, plan]) => plan.plans_truncated).map(([name]) => name)).toEqual([]);
      expect(ledgerIncident.fixture.count).toBe(11);
      expect(ledgerIncident.fixture.frozen_after.observed).toBe(11);
      expect(frozenAfterWrites.observed).toBe(11);
      expect(Object.keys(ledgerScalable.cases).length).toBe(11);
      expect(ledgerConcurrency.attempts).toBeGreaterThan(0);
      for (const measurement of Object.values(report.measurements)) {
        expect((measurement as { warm: { samples: number } }).warm.samples).toBe(scale.warmRuns);
      }
    } finally {
      await harness.close();
    }
  });
});
