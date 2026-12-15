import { AsyncLocalStorage } from 'node:async_hooks';
import { createHash } from 'node:crypto';
import { deepStrictEqual } from 'node:assert';

import type { AuthenticatedUser } from '../../src/auth/auth-user.js';
import { CredentialGateService } from '../../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../../src/authorization/rbac-rollout.js';
import { DashboardOverviewService } from '../../src/dashboard-overview/dashboard-overview.service.js';
import type { DatabaseService } from '../../src/database/database.service.js';
import { MembershipDeadlinesService } from '../../src/membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../../src/payments/financial-read.service.js';
import { setActiveTelemetryRuntime, type TelemetryRuntime } from '../../src/telemetry/telemetry.runtime.js';
import { customerFixture, id, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { resolveScope } from '../../src/customer-domain/scope/customer-scope.js';
import { compareSummary, foreignIdentifiers, loadSummaryOracle } from './dashboard-oracle.js';
import {
  classifyDatabaseCause,
  classifyFailure,
  evaluateRun,
  isAcceptable,
  type Expectation,
  type FailureRecord,
  type Verdict,
} from './dashboard-outcome.js';
import { deterministicId, roundMs, summary } from './perf-stats.js';

type Admin = CustomerPostgresHarness['admin'];
type Phase = 'admission' | 'acquire' | 'finish';
type Scale = { warmRuns: number; warmupRuns: number };

export type Workload = 'owner' | 'restricted' | 'single_tenant' | 'mixed_tenant';

type Probe = {
  operations: Record<string, number>;
  started: string[];
  phases: Record<Phase, number[]>;
  statements: number;
  transactions: number;
  reported: number;
  timeouts: number;
  rejections: number;
  poolInUse: number;
  poolWaiting: number;
  rawCause: FailureRecord | undefined;
};

type Actor = {
  name: string;
  user: AuthenticatedUser;
  organization: string;
  expectation: Expectation;
  visibleSites: readonly string[] | null;
  forbiddenSites: readonly string[];
};

type Run = {
  wallMs: number;
  startedMs: number | undefined;
  sectionMs: number[];
  sections: object[];
  failure: FailureRecord | undefined;
  verdict: Verdict;
  probe: Probe;
};

export type Observation = {
  actor: string;
  dataset: string;
  phase: 'cold' | 'warm' | 'concurrent' | 'recovery';
  workload?: Workload;
  round?: number;
  concurrency?: number;
  verdict: Verdict;
  failure?: FailureRecord;
  failure_phase?: string;
  sections_completed: number;
  wall_ms: number;
  first_section_ms: number | null;
  upcoming_ms: number | null;
  expired_ms: number | null;
  cash_ms: number | null;
  admission_ms: number | null;
  acquire_ms: number | null;
  transaction_ms: number | null;
  finish_ms: number | null;
  statements: number;
  transactions: number;
  admission_rejections: number;
  database_timeouts: number;
  unexpected_reports: number;
  pool_in_use_max: number;
  pool_waiting_max: number;
  digest: string;
};

const { atlas, rif, atlasOwner, atlasManager, atlasOne, atlasTwo, rifOnly } = customerFixture;

const restrictedUser = deterministicId('perf-dashboard:restricted-user');
const rifOwner = deterministicId('perf-dashboard:rif-owner');

const rollout = new RbacRolloutState([
  'payments.summary.read', 'memberships.read', 'members.read', 'plans.read', 'periods.read',
]);

const allSections = ['upcoming', 'expired', 'summary'] as const;

export const dashboardActors: readonly Actor[] = [
  {
    name: 'owner', user: { id: atlasOwner }, organization: atlas,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'site_restricted_summary_role', user: { id: restrictedUser }, organization: atlas,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: [atlasOne], forbiddenSites: [atlasTwo],
  },
  {
    name: 'manager_deadlines_only', user: { id: atlasManager }, organization: atlas,
    expectation: { kind: 'permitted', sections: ['upcoming', 'expired'] }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'rif_owner', user: { id: rifOwner }, organization: rif,
    expectation: { kind: 'permitted', sections: allSections }, visibleSites: null, forbiddenSites: [],
  },
  {
    name: 'denied_foreign_organization', user: { id: atlasOwner }, organization: rif,
    expectation: { kind: 'denied' }, visibleSites: null, forbiddenSites: [rifOnly],
  },
];

const workloads: Record<Workload, readonly string[]> = {
  owner: ['owner'],
  restricted: ['site_restricted_summary_role'],
  single_tenant: ['owner', 'site_restricted_summary_role', 'manager_deadlines_only'],
  mixed_tenant: ['owner', 'site_restricted_summary_role', 'rif_owner', 'manager_deadlines_only', 'denied_foreign_organization'],
};

const probes = new AsyncLocalStorage<Probe>();

function newProbe(): Probe {
  return {
    operations: {}, started: [], phases: { admission: [], acquire: [], finish: [] }, statements: 0, transactions: 0,
    reported: 0, timeouts: 0, rejections: 0, poolInUse: 0, poolWaiting: 0, rawCause: undefined,
  };
}

const probeRuntime: TelemetryRuntime = {
  reportUnexpectedError: () => {
    const probe = probes.getStore();
    if (probe) probe.reported += 1;
  },
  markDatabaseTimeout: () => {
    const probe = probes.getStore();
    if (probe) probe.timeouts += 1;
  },
  recordRequestMetric: (name, value) => {
    const probe = probes.getStore();
    if (!probe) return;
    if (name === 'db_admission_rejections') probe.rejections += value;
    if (name === 'db_pool_in_use_max') probe.poolInUse = Math.max(probe.poolInUse, value);
    if (name === 'db_pool_waiting_max') probe.poolWaiting = Math.max(probe.poolWaiting, value);
  },
  traceDatabaseOperation: async (operation, work) => {
    const probe = probes.getStore();
    if (!probe) return work(() => undefined);
    probe.started.push(operation);
    if (operation === 'identity_read' || operation === 'identity_write') probe.transactions += 1;
    const started = performance.now();
    try {
      return await work((phase, elapsedMs) => {
        probe.phases[phase].push(elapsedMs);
      });
    } finally {
      probe.operations[operation] = (probe.operations[operation] ?? 0) + performance.now() - started;
    }
  },
  countDatabaseStatement: () => {
    const probe = probes.getStore();
    if (probe) probe.statements += 1;
  },
};

export async function seedDashboardActors(admin: Admin, anchor: Date) {
  const role = deterministicId('perf-dashboard:role');
  const restrictedMembership = deterministicId('perf-dashboard:restricted-membership');
  const rifMembership = deterministicId('perf-dashboard:rif-membership');
  const anchorIso = anchor.toISOString();
  await admin.begin(async (sql) => {
    await sql`INSERT INTO auth.users VALUES (${restrictedUser}), (${rifOwner})`;
    await sql`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
      VALUES (${role}, ${atlas}, 'Perf dashboard desk', 1)`;
    await sql`INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
      SELECT ${role}, key FROM unnest(${sql.array([...rollout.enabledActions])}::text[]) AS key`;
    await sql`INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id, contact_email) VALUES
      (${restrictedMembership}, ${atlas}, ${restrictedUser}, NULL, ${role}, 'perf.desk@atlas.test'),
      (${rifMembership}, ${rif}, ${rifOwner}, 'owner', NULL, 'perf.owner@rif.test')`;
    await sql`INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
      VALUES (${deterministicId('perf-dashboard:assignment')}, ${atlas}, ${restrictedMembership}, ${atlasOne})`;
    await sql`SET LOCAL session_replication_role = replica`;
    await sql`CREATE TEMP TABLE perf_rif ON COMMIT DROP AS
      SELECT n, 'perf-dashboard:rif-period:' || n AS seed,
        ${anchorIso}::timestamptz - (ARRAY[interval '1 hour', interval '3 days', interval '40 days'])[n] AS received_at
      FROM generate_series(1, 3) n`;
    await sql`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
        starts_on, ends_on_exclusive, due_date, price_minor, status)
      SELECT md5(seed)::uuid, ${rif}, ${rifOnly}, ${id(52)}::uuid, ${id(72)}::uuid,
        (received_at AT TIME ZONE 'UTC')::date, (received_at AT TIME ZONE 'UTC')::date + 1,
        (received_at AT TIME ZONE 'UTC')::date, 25000, 'expected'
      FROM perf_rif`;
    await sql`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at,
        recorded_at, recorded_by_auth_user_id, collected_site_id)
      SELECT md5(seed || 'payment')::uuid, ${rif}, md5(seed)::uuid, 25000 * n, received_at, received_at,
        ${rifOwner}, ${rifOnly}
      FROM perf_rif`;
    await sql`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at)
      SELECT ${rif}, md5(seed || 'payment')::uuid, ${rifOwner}, 'perf reversal', ${anchorIso}::timestamptz - interval '30 minutes'
      FROM perf_rif WHERE n = 3`;
  });
}

function observedDatabase(database: DatabaseService): DatabaseService {
  return new Proxy(database, {
    get(target, key) {
      const value: unknown = Reflect.get(target, key, target);
      if (typeof value !== 'function') return value;
      const method = value as (...args: unknown[]) => unknown;
      if (key !== 'withIdentity') return method.bind(target);
      return async (...args: unknown[]) => {
        try {
          return await method.apply(target, args);
        } catch (error) {
          const probe = probes.getStore();
          if (probe) probe.rawCause = classifyDatabaseCause(error, { rejected: probe.rejections > 0 });
          throw error;
        }
      };
    },
  });
}

function dashboardFor(database: DatabaseService) {
  const observed = observedDatabase(database);
  const gate = new CredentialGateService(observed);
  const financial = new FinancialReadService(observed, rollout, gate);
  return new DashboardOverviewService(gate, rollout, new MembershipDeadlinesService(observed, rollout, gate), financial);
}

function runDashboard(dashboard: DashboardOverviewService, actor: Actor): Promise<Run> {
  const probe = newProbe();
  return probes.run(probe, async () => {
    const begun = performance.now();
    const sections: object[] = [];
    const sectionMs: number[] = [];
    let startedMs: number | undefined;
    let failure: FailureRecord | undefined;
    try {
      await dashboard.read(actor.user, actor.organization, '/dashboard-overview', new AbortController().signal,
        () => {
          startedMs ??= performance.now() - begun;
        },
        (delivered) => {
          sectionMs.push(performance.now() - begun);
          sections.push(delivered);
          return Promise.resolve();
        });
    } catch (error) {
      failure = classifyFailure(error, { rejected: probe.rejections > 0 }, probe.rawCause);
    }
    return {
      wallMs: performance.now() - begun, startedMs, sectionMs, sections, failure,
      verdict: evaluateRun(actor.expectation, { failure, sections }), probe,
    };
  });
}

function digest(run: Run): string {
  return createHash('sha256').update(JSON.stringify(run.sections)).digest('hex').slice(0, 16);
}

function failurePhase(probe: Probe): string {
  if (probe.rejections > 0) return 'admission';
  return probe.started.filter((name) => name !== 'identity_read').at(-1) ?? 'acquisition';
}

function observe(actor: Actor, run: Run, meta: Pick<Observation, 'dataset' | 'phase' | 'workload' | 'round' | 'concurrency'>): Observation {
  const { probe } = run;
  const op = (name: string) => (probe.operations[name] === undefined ? null : roundMs(probe.operations[name]));
  const phase = (name: Phase) => (probe.phases[name][0] === undefined ? null : roundMs(probe.phases[name][0]));
  return {
    actor: actor.name,
    ...meta,
    verdict: run.verdict,
    ...(run.failure ? { failure: run.failure, failure_phase: failurePhase(probe) } : {}),
    sections_completed: run.sections.length,
    wall_ms: roundMs(run.wallMs),
    first_section_ms: run.sectionMs[0] === undefined ? null : roundMs(run.sectionMs[0]),
    upcoming_ms: op('dashboard_upcoming'),
    expired_ms: op('dashboard_expired'),
    cash_ms: op('dashboard_cash_summary'),
    admission_ms: phase('admission'),
    acquire_ms: phase('acquire'),
    transaction_ms: op('identity_read'),
    finish_ms: phase('finish'),
    statements: probe.statements,
    transactions: probe.transactions,
    admission_rejections: probe.rejections,
    database_timeouts: probe.timeouts,
    unexpected_reports: probe.reported,
    pool_in_use_max: probe.poolInUse,
    pool_waiting_max: probe.poolWaiting,
    digest: digest(run),
  };
}

function numbers(entries: Observation[], field: keyof Observation): number[] {
  return entries.flatMap((entry) => {
    const value = entry[field];
    return typeof value === 'number' ? [value] : [];
  });
}

export function summarizeObservations(observations: Observation[]) {
  const acceptable = observations.filter((entry) => isAcceptable(entry.verdict));
  const failed = observations.filter((entry) => !isAcceptable(entry.verdict));
  const verdicts: Record<string, number> = {};
  const failures: Record<string, number> = {};
  for (const entry of observations) {
    verdicts[entry.verdict] = (verdicts[entry.verdict] ?? 0) + 1;
    if (entry.failure && entry.verdict !== 'expected_denial') {
      const key = `${entry.failure.category}${entry.failure.cause ? `:${entry.failure.cause}` : ''}`;
      failures[key] = (failures[key] ?? 0) + 1;
    }
  }
  const mean = (field: keyof Observation) => roundMs(numbers(observations, field).reduce((sum, value) => sum + value, 0) / Math.max(observations.length, 1));
  return {
    attempts: observations.length,
    acceptable: acceptable.length,
    unacceptable: failed.length,
    verdicts,
    failures_by_category: failures,
    unexpected_reports: observations.reduce((sum, entry) => sum + entry.unexpected_reports, 0),
    distinct_digests: new Set(acceptable.map((entry) => entry.digest)).size,
    wall_acceptable: summary(numbers(acceptable, 'wall_ms')),
    wall_unacceptable: summary(numbers(failed, 'wall_ms')),
    first_section: summary(numbers(acceptable, 'first_section_ms')),
    upcoming: summary(numbers(acceptable, 'upcoming_ms')),
    expired: summary(numbers(acceptable, 'expired_ms')),
    cash_summary: summary(numbers(acceptable, 'cash_ms')),
    admission: summary(numbers(observations, 'admission_ms')),
    acquire: summary(numbers(observations, 'acquire_ms')),
    transaction: summary(numbers(observations, 'transaction_ms')),
    finish: summary(numbers(observations, 'finish_ms')),
    statements_per_attempt: mean('statements'),
    transactions_per_attempt: mean('transactions'),
  };
}

function actorNamed(name: string): Actor {
  const actor = dashboardActors.find((candidate) => candidate.name === name);
  if (!actor) throw new Error(`Unknown dashboard actor ${name}`);
  return actor;
}

export type Verification = { actor: string; checked: boolean; mismatches: string[]; foreign_identifiers: string[] };

async function verifyRun(admin: Admin, actor: Actor, run: Run): Promise<Verification> {
  const { expectation } = actor;
  if (expectation.kind === 'denied') {
    return { actor: actor.name, checked: true, mismatches: run.verdict === 'expected_denial' ? [] : [`verdict ${run.verdict}`], foreign_identifiers: [] };
  }
  if (run.verdict !== 'complete') return { actor: actor.name, checked: false, mismatches: [`verdict ${run.verdict}`], foreign_identifiers: [] };
  const mismatches: string[] = [];
  const delivered: Record<string, unknown> = Object.assign({}, ...run.sections);
  for (const key of ['upcoming', 'expired'] as const) {
    if (!expectation.sections.includes(key)) continue;
    const section = delivered[key];
    if (typeof section !== 'object' || section === null || !('items' in section) || !Array.isArray(section.items)) {
      mismatches.push(`${key}: unexpected section shape`);
    } else if (section.items.length > 6) {
      mismatches.push(`${key}: more than the page limit`);
    }
  }
  if (expectation.sections.includes('summary')) {
    const oracle = await loadSummaryOracle(admin, actor.organization, actor.visibleSites);
    mismatches.push(...compareSummary(delivered.summary as Parameters<typeof compareSummary>[0], oracle));
  } else if ('summary' in delivered) {
    mismatches.push('summary delivered to an actor without cash-summary access');
  }
  const foreign = await foreignIdentifiers(admin, actor.organization, actor.forbiddenSites, run.sections);
  return { actor: actor.name, checked: true, mismatches, foreign_identifiers: foreign };
}

export type DashboardContext = {
  admin: Admin;
  database: DatabaseService;
  freshDatabase: () => DatabaseService;
  dataset: string;
  scale: Scale;
  statistics: boolean;
};

export async function measureDashboardLifecycle(context: DashboardContext) {
  const { admin, database, freshDatabase, dataset, scale } = context;
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const verification: Verification[] = [];
    const cold: Observation[] = [];
    for (const actor of dashboardActors) {
      const fresh = freshDatabase();
      try {
        const run = await runDashboard(dashboardFor(fresh), actor);
        cold.push(observe(actor, run, { dataset, phase: 'cold' }));
        verification.push(await verifyRun(admin, actor, run));
      } finally {
        await fresh.onModuleDestroy();
      }
    }

    const dashboard = dashboardFor(database);
    const warm: Record<string, { observations: Observation[]; summary: ReturnType<typeof summarizeObservations> }> = {};
    const references = new Map<string, string>();
    const delivered: Record<string, object[]> = {};
    for (const actor of dashboardActors) {
      for (let run = 0; run < scale.warmupRuns; run += 1) await runDashboard(dashboard, actor);
      const observations: Observation[] = [];
      let last: Run | undefined;
      for (let run = 0; run < scale.warmRuns; run += 1) {
        last = await runDashboard(dashboard, actor);
        observations.push(observe(actor, last, { dataset, phase: 'warm', round: run }));
      }
      if (last) {
        verification.push(await verifyRun(admin, actor, last));
        if (last.verdict === 'complete') references.set(actor.name, digest(last));
        delivered[actor.name] = last.sections;
      }
      warm[actor.name] = { observations, summary: summarizeObservations(observations) };
    }
    return { dataset, cold, warm, verification, references: Object.fromEntries(references), delivered };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

async function runtimeTotals(admin: Admin) {
  const [row] = await admin<{ calls: string; plan: number; exec: number; hit: string; read: string }[]>`
    SELECT coalesce(sum(calls), 0)::text AS calls, coalesce(sum(total_plan_time), 0) AS plan,
      coalesce(sum(total_exec_time), 0) AS exec, coalesce(sum(shared_blks_hit), 0)::text AS hit,
      coalesce(sum(shared_blks_read), 0)::text AS read
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
  return {
    calls: Number(row?.calls ?? 0), plan: Number(row?.plan ?? 0), exec: Number(row?.exec ?? 0),
    hit: Number(row?.hit ?? 0), read: Number(row?.read ?? 0),
  };
}

export async function measureDashboardLadder(
  context: DashboardContext,
  references: Record<string, string>,
  options: { levels: readonly number[]; rounds: number; workloads: readonly Workload[] },
) {
  const { admin, database, dataset, statistics } = context;
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const dashboard = dashboardFor(database);
    const cells = [];
    for (const workload of options.workloads) {
      const names = workloads[workload];
      for (const level of options.levels) {
        const before = statistics ? await runtimeTotals(admin) : undefined;
        const observations: Observation[] = [];
        const mismatches: string[] = [];
        const roundDurations: number[] = [];
        for (let round = 0; round < options.rounds; round += 1) {
          const started = performance.now();
          const results = await Promise.all(Array.from({ length: level }, async (_unused, index) => {
            const actor = actorNamed(names[(round + index) % names.length]);
            return { actor, run: await runDashboard(dashboard, actor) };
          }));
          roundDurations.push(performance.now() - started);
          for (const { actor, run } of results) {
            observations.push(observe(actor, run, { dataset, phase: 'concurrent', workload, round, concurrency: level }));
            const reference = references[actor.name];
            if (run.verdict === 'complete' && reference !== undefined && digest(run) !== reference) {
              mismatches.push(`${actor.name} round ${round}`);
            }
          }
        }
        const after = statistics ? await runtimeTotals(admin) : undefined;
        const recovery: Observation[] = [];
        for (let attempt = 0; attempt < 3; attempt += 1) {
          const actor = actorNamed('owner');
          recovery.push(observe(actor, await runDashboard(dashboard, actor), { dataset, phase: 'recovery', workload, concurrency: level }));
        }
        const totalSeconds = roundDurations.reduce((sum, value) => sum + value, 0) / 1000;
        const accepted = observations.filter((entry) => isAcceptable(entry.verdict)).length;
        const perAttempt = Math.max(observations.length, 1);
        cells.push({
          workload,
          level,
          rounds: options.rounds,
          summary: summarizeObservations(observations),
          round: summary(roundDurations),
          throughput_per_s: totalSeconds > 0 ? roundMs(accepted / totalSeconds) : null,
          attempted_per_s: totalSeconds > 0 ? roundMs(observations.length / totalSeconds) : null,
          digest_mismatches: mismatches,
          database: before && after ? {
            statements: after.calls - before.calls,
            planning_ms_per_attempt: roundMs((after.plan - before.plan) / perAttempt),
            execution_ms_per_attempt: roundMs((after.exec - before.exec) / perAttempt),
            shared_hit_per_attempt: Math.round((after.hit - before.hit) / perAttempt),
            shared_read_per_attempt: Math.round((after.read - before.read) / perAttempt),
          } : null,
          recovery: { verdicts: recovery.map((entry) => entry.verdict), wall: summary(recovery.map((entry) => entry.wall_ms)) },
          observations,
        });
      }
    }
    return cells;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

export const dashboardPlanTargets = dashboardActors
  .filter((actor) => actor.name === 'owner' || actor.name === 'site_restricted_summary_role')
  .map((actor) => ({
    name: `dashboard.${actor.name}`,
    run: (database: DatabaseService) => runDashboard(dashboardFor(database), actor).then((run) => {
      deepStrictEqual(run.verdict, 'complete');
      return run.sections;
    }),
  }));

type Counter = {
  label: string; calls: number; rows: number; plan: number; exec: number;
  hit: number; read: number; tempRead: number; tempWritten: number;
};

async function snapshot(admin: Admin): Promise<Map<string, Counter>> {
  const rows = await admin<{
    queryid: string; label: string; calls: string; rows: string; plan: number; exec: number;
    hit: string; read: string; temp_read: string; temp_written: string;
  }[]>`SELECT queryid::text, left(regexp_replace(query, '\\s+', ' ', 'g'), 80) AS label, calls::text, rows::text,
      total_plan_time AS plan, total_exec_time AS exec, shared_blks_hit::text AS hit, shared_blks_read::text AS read,
      temp_blks_read::text AS temp_read, temp_blks_written::text AS temp_written
    FROM pg_stat_statements WHERE userid = 'gymtrack_runtime'::regrole AND toplevel`;
  return new Map(rows.map((row) => [row.queryid, {
    label: row.label, calls: Number(row.calls), rows: Number(row.rows), plan: Number(row.plan), exec: Number(row.exec),
    hit: Number(row.hit), read: Number(row.read), tempRead: Number(row.temp_read), tempWritten: Number(row.temp_written),
  }]));
}

function difference(before: Map<string, Counter>, after: Map<string, Counter>): Map<string, Counter> {
  const changed = new Map<string, Counter>();
  for (const [queryid, current] of after) {
    const previous = before.get(queryid);
    if (current.calls - (previous?.calls ?? 0) <= 0) continue;
    changed.set(queryid, {
      label: current.label,
      calls: current.calls - (previous?.calls ?? 0),
      rows: current.rows - (previous?.rows ?? 0),
      plan: current.plan - (previous?.plan ?? 0),
      exec: current.exec - (previous?.exec ?? 0),
      hit: current.hit - (previous?.hit ?? 0),
      read: current.read - (previous?.read ?? 0),
      tempRead: current.tempRead - (previous?.tempRead ?? 0),
      tempWritten: current.tempWritten - (previous?.tempWritten ?? 0),
    });
  }
  return changed;
}

const controlStatement = /^\s*(begin|commit|rollback|savepoint|release|set|show)\b/i;

function describeStatements(changed: Map<string, Counter>, runs: number, exclude?: Map<string, Counter>) {
  const counted = [...changed].filter(([queryid, counter]) => !controlStatement.test(counter.label) && !exclude?.has(queryid));
  return {
    observed_per_run: roundMs(counted.reduce((sum, [, counter]) => sum + counter.calls, 0) / runs),
    statements: counted
      .sort((left, right) => right[1].plan + right[1].exec - left[1].plan - left[1].exec)
      .slice(0, 4)
      .map(([queryid, counter]) => ({
        queryid,
        label: counter.label,
        calls_per_run: roundMs(counter.calls / runs),
        rows_per_call: roundMs(counter.rows / counter.calls),
        planning_ms_per_call: roundMs(counter.plan / counter.calls),
        execution_ms_per_call: roundMs(counter.exec / counter.calls),
        shared_hit_per_call: Math.round(counter.hit / counter.calls),
        shared_read_per_call: Math.round(counter.read / counter.calls),
        temp_blocks_read_per_call: Math.round(counter.tempRead / counter.calls),
        temp_blocks_written_per_call: Math.round(counter.tempWritten / counter.calls),
      })),
  };
}

type SectionName = 'upcoming' | 'expired' | 'summary';

async function isolatedRequest(database: DatabaseService, actor: Actor, section: SectionName | undefined) {
  const observed = observedDatabase(database);
  const gate = new CredentialGateService(observed);
  const deadlines = new MembershipDeadlinesService(observed, rollout, gate);
  const financial = new FinancialReadService(observed, rollout, gate);
  const probe = newProbe();
  await probes.run(probe, () => gate.withAllowedIdentityRead(actor.user, async (tx) => {
    const scope = await resolveScope(tx, actor.user.id, actor.organization);
    if (section === 'upcoming') await tx.transaction((inner) => deadlines.readPage(inner, scope, { view: 'upcoming' }, { limit: 6, offset: 0 }));
    if (section === 'expired') await tx.transaction((inner) => deadlines.readPage(inner, scope, { view: 'expired' }, { limit: 6, offset: 0 }));
    if (section === 'summary') await tx.transaction((inner) => financial.readSummary(inner, scope));
  }, { acquisitionTimeoutMs: 2_000, statementTimeoutMs: 5_000, lockTimeoutMs: 2_000, signal: new AbortController().signal }));
  return probe.statements;
}

export async function measureDashboardStatements(admin: Admin, database: DatabaseService, runs: number) {
  const dashboard = dashboardFor(database);
  const results: Record<string, {
    runs: number;
    verdicts: Verdict[];
    total: ReturnType<typeof describeStatements> & { expected_per_run: number; counts_match: boolean };
    sections: Record<string, ReturnType<typeof describeStatements> & { expected_per_run: number; counts_match: boolean }>;
  }> = {};
  setActiveTelemetryRuntime(probeRuntime);
  try {
    for (const actor of dashboardActors.filter((candidate) => candidate.expectation.kind === 'permitted')) {
      await runDashboard(dashboard, actor);
      const before = await snapshot(admin);
      const verdicts: Verdict[] = [];
      let logged = 0;
      for (let run = 0; run < runs; run += 1) {
        const result = await runDashboard(dashboard, actor);
        verdicts.push(result.verdict);
        logged += result.probe.statements;
      }
      const totalDiff = difference(before, await snapshot(admin));
      const total = describeStatements(totalDiff, runs);
      const baseline = async (section: SectionName | undefined) => {
        await isolatedRequest(database, actor, section);
        const start = await snapshot(admin);
        let statements = 0;
        for (let run = 0; run < runs; run += 1) statements += await isolatedRequest(database, actor, section);
        const diff = difference(start, await snapshot(admin));
        return { statements: statements / runs, diff };
      };
      const scopeOnly = await baseline(undefined);
      const sections: Record<string, ReturnType<typeof describeStatements> & { expected_per_run: number; counts_match: boolean }> = {};
      const expectation = actor.expectation.kind === 'permitted' ? actor.expectation.sections : [];
      for (const section of expectation) {
        const measured = await baseline(section);
        const described = describeStatements(measured.diff, runs, scopeOnly.diff);
        const expected = roundMs(measured.statements - scopeOnly.statements);
        sections[section] = { ...described, expected_per_run: expected, counts_match: described.observed_per_run === expected };
      }
      results[actor.name] = {
        runs,
        verdicts,
        total: { ...total, expected_per_run: roundMs(logged / runs), counts_match: total.observed_per_run === roundMs(logged / runs) },
        sections,
      };
    }
    return results;
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

export type DashboardMeasurement = Awaited<ReturnType<typeof measureDashboardLifecycle>>;
export type LadderCells = Awaited<ReturnType<typeof measureDashboardLadder>>;
export type StatementMeasurement = Awaited<ReturnType<typeof measureDashboardStatements>>;

export function dashboardAcceptanceFailures(
  lifecycle: DashboardMeasurement,
  ladder: LadderCells,
  statements: StatementMeasurement,
): string[] {
  const failures: string[] = [];
  const unacceptable = (label: string, entries: Observation[]) => {
    const bad = entries.filter((entry) => !isAcceptable(entry.verdict));
    if (bad.length > 0) failures.push(`${label}: ${bad.length}/${entries.length} unacceptable (${[...new Set(bad.map((entry) => entry.verdict))].join(',')})`);
    const reports = entries.reduce((sum, entry) => sum + entry.unexpected_reports, 0);
    if (reports > 0) failures.push(`${label}: ${reports} unexpected error reports`);
  };
  unacceptable('cold', lifecycle.cold);
  for (const [actor, measured] of Object.entries(lifecycle.warm)) {
    unacceptable(`warm ${actor}`, measured.observations);
    if (measured.summary.distinct_digests > 1) failures.push(`warm ${actor}: ${measured.summary.distinct_digests} distinct results`);
  }
  for (const check of lifecycle.verification) {
    if (check.mismatches.length > 0) failures.push(`verification ${check.actor}: ${check.mismatches.slice(0, 3).join('; ')}`);
    if (check.foreign_identifiers.length > 0) failures.push(`verification ${check.actor}: ${check.foreign_identifiers.length} foreign identifiers`);
  }
  for (const cell of ladder) {
    const label = `concurrency ${cell.workload} x${cell.level}`;
    unacceptable(label, cell.observations);
    if (cell.digest_mismatches.length > 0) failures.push(`${label}: ${cell.digest_mismatches.length} result mismatches`);
    if (cell.recovery.verdicts.some((verdict) => verdict !== 'complete')) failures.push(`${label}: no recovery after contention`);
  }
  for (const [actor, measured] of Object.entries(statements)) {
    if (measured.verdicts.some((verdict) => verdict !== 'complete')) failures.push(`statements ${actor}: unacceptable invocation`);
    if (!measured.total.counts_match) failures.push(`statements ${actor}: expected ${measured.total.expected_per_run} observed ${measured.total.observed_per_run}`);
    for (const [section, entry] of Object.entries(measured.sections)) {
      if (!entry.counts_match) failures.push(`statements ${actor} ${section}: expected ${entry.expected_per_run} observed ${entry.observed_per_run}`);
    }
  }
  return failures;
}
