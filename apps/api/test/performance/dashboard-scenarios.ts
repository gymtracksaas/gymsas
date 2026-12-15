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
import { deterministicId, roundMs, summary } from './perf-stats.js';

type Phase = 'admission' | 'acquire' | 'finish';
type SectionKey = 'upcoming' | 'expired' | 'summary';
type Scale = { warmRuns: number; warmupRuns: number; concurrency: number };

type Probe = {
  operations: Record<string, number>;
  phases: Record<Phase, number[]>;
  statements: number;
  transactions: number;
  reported: number;
};

type Actor = {
  name: string;
  user: AuthenticatedUser;
  organization: string;
  sections: readonly SectionKey[] | 'denied';
};

type Run = {
  wallMs: number;
  startedMs: number | undefined;
  sectionMs: number[];
  sections: object[];
  failed: boolean;
  failure: string | undefined;
  probe: Probe;
};

const { atlas, rif, atlasOwner, atlasManager, atlasOne, rifOnly } = customerFixture;

const restrictedUser = deterministicId('perf-dashboard:restricted-user');
const rifOwner = deterministicId('perf-dashboard:rif-owner');

const rollout = new RbacRolloutState([
  'payments.summary.read', 'memberships.read', 'members.read', 'plans.read', 'periods.read',
]);

const allSections = ['upcoming', 'expired', 'summary'] as const;

export const dashboardActors: readonly Actor[] = [
  { name: 'owner', user: { id: atlasOwner }, organization: atlas, sections: allSections },
  { name: 'site_restricted_summary_role', user: { id: restrictedUser }, organization: atlas, sections: allSections },
  { name: 'manager_deadlines_only', user: { id: atlasManager }, organization: atlas, sections: ['upcoming', 'expired'] },
  { name: 'rif_owner', user: { id: rifOwner }, organization: rif, sections: allSections },
  { name: 'denied_foreign_organization', user: { id: atlasOwner }, organization: rif, sections: 'denied' },
];

const mixedTenants = ['owner', 'site_restricted_summary_role', 'rif_owner', 'denied_foreign_organization',
  'owner', 'manager_deadlines_only', 'rif_owner', 'owner'] as const;

const probes = new AsyncLocalStorage<Probe>();

const probeRuntime: TelemetryRuntime = {
  reportUnexpectedError: () => {
    const probe = probes.getStore();
    if (probe) probe.reported += 1;
  },
  traceDatabaseOperation: async (operation, work) => {
    const probe = probes.getStore();
    if (!probe) return work(() => undefined);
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

export async function seedDashboardActors(admin: CustomerPostgresHarness['admin'], anchor: Date) {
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

function dashboardFor(database: DatabaseService) {
  const gate = new CredentialGateService(database);
  const financial = new FinancialReadService(database, rollout, gate);
  return new DashboardOverviewService(gate, rollout, new MembershipDeadlinesService(database, rollout, gate), financial);
}

function runDashboard(dashboard: DashboardOverviewService, actor: Actor): Promise<Run> {
  const probe: Probe = {
    operations: {}, phases: { admission: [], acquire: [], finish: [] }, statements: 0, transactions: 0, reported: 0,
  };
  return probes.run(probe, async () => {
    const begun = performance.now();
    const sections: object[] = [];
    const sectionMs: number[] = [];
    let startedMs: number | undefined;
    let failure: string | undefined;
    try {
      await dashboard.read(actor.user, actor.organization, '/dashboard-overview', new AbortController().signal,
        () => {
          startedMs ??= performance.now() - begun;
        },
        (section) => {
          sectionMs.push(performance.now() - begun);
          sections.push(section);
          return Promise.resolve();
        });
    } catch (error) {
      failure = error instanceof Error ? `${error.name}${'code' in error ? `:${String(error.code)}` : ''}` : 'unknown';
    }
    return { wallMs: performance.now() - begun, startedMs, sectionMs, sections, failed: failure !== undefined, failure, probe };
  });
}

function isComplete(actor: Actor, run: Run): boolean {
  if (actor.sections === 'denied') return run.failed && run.sections.length === 0;
  const keys = run.sections.flatMap((section) => Object.keys(section));
  return !run.failed && keys.join() === actor.sections.join() &&
    run.sections.every((section) => Object.values(section).every((value) => value !== null && value !== undefined));
}

function digest(run: Run): string {
  return createHash('sha256').update(JSON.stringify(run.sections)).digest('hex');
}

function failureReasons(runs: Run[]) {
  const counts: Record<string, number> = {};
  for (const run of runs) if (run.failure) counts[run.failure] = (counts[run.failure] ?? 0) + 1;
  return counts;
}

function aggregate(actor: Actor, runs: Run[]) {
  const incomplete = runs.filter((run) => !isComplete(actor, run)).length;
  const digests = new Set(runs.map(digest));
  const operations = new Map<string, number[]>();
  for (const run of runs) {
    for (const [name, elapsed] of Object.entries(run.probe.operations)) {
      operations.set(name, [...(operations.get(name) ?? []), elapsed]);
    }
  }
  const phase = (name: Phase) => summary(runs.flatMap((run) => run.probe.phases[name]));
  const mean = (pick: (probe: Probe) => number) =>
    roundMs(runs.reduce((sum, run) => sum + pick(run.probe), 0) / runs.length);
  return {
    expected_sections: actor.sections,
    samples: runs.length,
    incomplete_or_failed: incomplete,
    failure_reasons: failureReasons(runs),
    unexpected_reports: runs.reduce((sum, run) => sum + run.probe.reported, 0),
    result_digests: digests.size,
    result_digest: [...digests][0]?.slice(0, 16) ?? null,
    wall: summary(runs.map((run) => run.wallMs)),
    started: summary(runs.flatMap((run) => (run.startedMs === undefined ? [] : [run.startedMs]))),
    first_section: summary(runs.flatMap((run) => (run.sectionMs[0] === undefined ? [] : [run.sectionMs[0]]))),
    operations: Object.fromEntries([...operations].map(([name, values]) => [name, summary(values)])),
    admission: phase('admission'),
    acquire: phase('acquire'),
    finish: phase('finish'),
    statements_per_run: mean((probe) => probe.statements),
    transactions_per_run: mean((probe) => probe.transactions),
  };
}

function actorNamed(name: string): Actor {
  const actor = dashboardActors.find((candidate) => candidate.name === name);
  if (!actor) throw new Error(`Unknown dashboard actor ${name}`);
  return actor;
}

export async function measureDashboard(
  database: DatabaseService,
  freshDatabase: () => DatabaseService,
  scale: Scale,
) {
  setActiveTelemetryRuntime(probeRuntime);
  try {
    const cold: Record<string, unknown> = {};
    for (const actor of dashboardActors) {
      const fresh = freshDatabase();
      try {
        cold[actor.name] = aggregate(actor, [await runDashboard(dashboardFor(fresh), actor)]);
      } finally {
        await fresh.onModuleDestroy();
      }
    }

    const dashboard = dashboardFor(database);
    const references = new Map<string, string>();
    const warm: Record<string, unknown> = {};
    for (const actor of dashboardActors) {
      for (let run = 0; run < scale.warmupRuns; run += 1) await runDashboard(dashboard, actor);
      const runs: Run[] = [];
      for (let run = 0; run < scale.warmRuns; run += 1) runs.push(await runDashboard(dashboard, actor));
      warm[actor.name] = aggregate(actor, runs);
      references.set(actor.name, digest(runs[0]));
    }

    const mixed = mixedTenants.slice(0, Math.max(1, Math.min(scale.concurrency, mixedTenants.length))).map(actorNamed);
    const requests = Array.from({ length: scale.concurrency }, (_, index) => mixed[index % mixed.length]);
    const attempts: { actor: Actor; run: Run }[] = [];
    const rounds: number[] = [];
    for (let round = 0; round < scale.warmRuns; round += 1) {
      const started = performance.now();
      attempts.push(...await Promise.all(requests.map(async (actor) => ({ actor, run: await runDashboard(dashboard, actor) }))));
      rounds.push(performance.now() - started);
    }
    const contention = {
      concurrency: scale.concurrency,
      tenants: new Set(mixed.map((actor) => actor.organization)).size,
      attempts: attempts.length,
      incomplete_or_failed: attempts.filter(({ actor, run }) => !isComplete(actor, run)).length,
      failure_reasons: failureReasons(attempts.map((attempt) => attempt.run)),
      cross_actor_result_mismatches: attempts.filter(({ actor, run }) =>
        actor.sections !== 'denied' && !run.failed && digest(run) !== references.get(actor.name)).length,
      round: summary(rounds),
      by_actor: Object.fromEntries([...new Set(mixed)].map((actor) => [
        actor.name,
        aggregate(actor, attempts.filter((attempt) => attempt.actor === actor).map((attempt) => attempt.run)),
      ])),
    };
    return { cold, warm, contention, result_digests: Object.fromEntries(references) };
  } finally {
    setActiveTelemetryRuntime(undefined);
  }
}

export const dashboardPlanTargets = dashboardActors
  .filter((actor) => actor.name === 'owner' || actor.name === 'site_restricted_summary_role')
  .map((actor) => ({
    name: `dashboard.${actor.name}`,
    run: (database: DatabaseService) => runDashboard(dashboardFor(database), actor).then((run) => {
      deepStrictEqual(isComplete(actor, run), true);
      return run.sections;
    }),
  }));

export async function measureDashboardStatements(
  admin: CustomerPostgresHarness['admin'],
  database: DatabaseService,
  runs: number,
) {
  const dashboard = dashboardFor(database);
  const results: Record<string, unknown> = {};
  for (const actor of dashboardActors.filter((candidate) => candidate.sections !== 'denied')) {
    await runDashboard(dashboard, actor);
    await admin`SELECT pg_stat_statements_reset()`;
    for (let run = 0; run < runs; run += 1) await runDashboard(dashboard, actor);
    const rows = await admin<{
      query: string; calls: number; rows: number; plan: number; exec: number;
      hit: number; read: number; temp_read: number; temp_written: number;
    }[]>`SELECT left(regexp_replace(query, '\\s+', ' ', 'g'), 90) AS query, calls::int, rows::int,
        total_plan_time AS plan, total_exec_time AS exec, shared_blks_hit::int AS hit, shared_blks_read::int AS read,
        temp_blks_read::int AS temp_read, temp_blks_written::int AS temp_written
      FROM pg_stat_statements
      WHERE userid = 'gymtrack_runtime'::regrole AND toplevel AND calls >= ${runs}
        AND query !~* '^\\s*(begin|commit|rollback|savepoint|release|set|select set_config)'
      ORDER BY total_plan_time + total_exec_time DESC LIMIT 6`;
    results[actor.name] = rows.map((row) => ({
      query: row.query,
      calls: row.calls,
      rows_per_call: roundMs(row.rows / row.calls),
      planning_ms_per_call: roundMs(Number(row.plan) / row.calls),
      execution_ms_per_call: roundMs(Number(row.exec) / row.calls),
      shared_hit_per_call: Math.round(row.hit / row.calls),
      shared_read_per_call: Math.round(row.read / row.calls),
      temp_blocks_read_per_call: Math.round(row.temp_read / row.calls),
      temp_blocks_written_per_call: Math.round(row.temp_written / row.calls),
    }));
  }
  return results;
}
