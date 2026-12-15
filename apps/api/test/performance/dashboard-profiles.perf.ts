import { writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';

import { customerFixture, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import {
  dashboardAcceptanceFailures,
  measureDashboardLadder,
  measureDashboardLifecycle,
  measureDashboardStatements,
  seedDashboardActors,
  type Workload,
} from './dashboard-scenarios.js';
import { seedPayments, seedTinyPayments } from './perf-seed.js';
import { hostState } from './perf-stats.js';
import { perfAnchor, positive, runtimeDatabase } from './perf-support.js';

const profiles = {
  tiny: { members: 0, payments: 4, windowShare: undefined },
  standard: { members: 10_000, payments: 10_000, windowShare: 0.2 },
  large: { members: 10_000, payments: 100_000, windowShare: 0.1 },
  history_heavy: { members: 10_000, payments: 100_000, windowShare: 0.005 },
  recent_heavy: { members: 10_000, payments: 50_000, windowShare: 0.8 },
} as const;

type ProfileName = keyof typeof profiles;

const selected = process.env.GYMTRACK_PERF_PROFILE;
if (selected !== undefined && !(selected in profiles)) {
  throw new Error(`GYMTRACK_PERF_PROFILE must be one of ${Object.keys(profiles).join(', ')}`);
}

const { atlas, atlasOne, atlasTwo, atlasOwner, atlasManager } = customerFixture;
const anchor = perfAnchor();
const mode = process.env.GYMTRACK_PERF_MODE ?? 'acceptance';
const scale = {
  warmRuns: positive('GYMTRACK_PERF_WARM_RUNS', 15),
  warmupRuns: positive('GYMTRACK_PERF_WARMUP_RUNS', 3),
  concurrency: positive('GYMTRACK_PERF_CONCURRENCY', 8),
};
const ladder = {
  levels: (process.env.GYMTRACK_PERF_LADDER_LEVELS ?? '1,2,4,8').split(',').map(Number),
  rounds: positive('GYMTRACK_PERF_LADDER_ROUNDS', 5),
  workloads: (process.env.GYMTRACK_PERF_LADDER_WORKLOADS ?? 'owner,restricted,single_tenant,mixed_tenant').split(',') as Workload[],
};

async function datasetFacts(admin: CustomerPostgresHarness['admin']) {
  const [row] = await admin<{
    members: string; payments: string; atlas_payments: string; window_payments: string; reversals: string;
    window_reversals: string; groups: string;
  }[]>`SELECT (SELECT count(*) FROM app.customers) AS members,
      (SELECT count(*) FROM app.payments) AS payments,
      (SELECT count(*) FROM app.payments WHERE organization_id = ${atlas}) AS atlas_payments,
      (SELECT count(*) FROM app.payments WHERE received_at >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS window_payments,
      (SELECT count(*) FROM app.payment_reversals) AS reversals,
      (SELECT count(*) FROM app.payment_reversals WHERE reversed_at >= date_trunc('month', now() AT TIME ZONE 'UTC')) AS window_reversals,
      (SELECT count(*) FROM (SELECT DISTINCT organization_id, collected_site_id, recorded_by_auth_user_id FROM app.payments) g) AS groups`;
  return row;
}

type Bucket = { count: number; netAmountMinor: string; reversedCount: number; reversedAmountMinor: string };

function bucket(count: number, net: number, reversedCount: number, reversed: number): Bucket {
  return { count, netAmountMinor: String(net), reversedCount, reversedAmountMinor: String(reversed) };
}

async function tinyExpectations(admin: CustomerPostgresHarness['admin'], delivered: Record<string, object[]>) {
  const [clock] = await admin<{ day: number; minute: number }[]>`
    SELECT least(extract(day from now() AT TIME ZONE s.timezone), 99)::int AS day,
      (extract(hour from now() AT TIME ZONE s.timezone) * 60 + extract(minute from now() AT TIME ZONE s.timezone))::int AS minute
    FROM app.sites s WHERE s.id = ${atlasOne}`;
  if (!clock || clock.day < 11 || clock.minute < 15) return { checked: false, reason: 'site-local date guard', mismatches: [] as string[] };
  const mismatches: string[] = [];
  const same = (label: string, actual: unknown, expected: Bucket) => {
    if (JSON.stringify(actual) !== JSON.stringify(expected)) mismatches.push(`${label}: ${JSON.stringify(actual)} != ${JSON.stringify(expected)}`);
  };
  const today = bucket(1, 3300, 1, 2200);
  const month = bucket(2, 7700, 1, 2200);
  const zero = bucket(0, 0, 0, 0);
  const summaryOf = (actor: string) => Object.assign({}, ...(delivered[actor] ?? [])).summary as {
    today: Bucket; week: Bucket; month: Bucket;
    sites: { siteId: string; today: Bucket; week: Bucket; month: Bucket }[];
    assistants: { authUserId: string; today: Bucket; month: Bucket }[];
  } | undefined;
  const owner = summaryOf('owner');
  if (!owner) return { checked: true, reason: null, mismatches: ['owner summary missing'] };
  same('owner today', owner.today, today);
  same('owner week', owner.week, today);
  same('owner month', owner.month, month);
  const one = owner.sites.find((site) => site.siteId === atlasOne);
  const two = owner.sites.find((site) => site.siteId === atlasTwo);
  same('owner site one month', one?.month, month);
  same('owner site two today', two?.today, zero);
  same('owner site two month', two?.month, zero);
  same('owner collector owner today', owner.assistants.find((entry) => entry.authUserId === atlasOwner)?.today, today);
  same('owner collector manager month', owner.assistants.find((entry) => entry.authUserId === atlasManager)?.month, bucket(1, 4400, 0, 0));
  const restricted = summaryOf('site_restricted_summary_role');
  same('restricted month', restricted?.month, month);
  if (restricted?.sites.length !== 1 || restricted.sites[0]?.siteId !== atlasOne) mismatches.push('restricted role does not see exactly the assigned site');
  const manager = Object.assign({}, ...(delivered.manager_deadlines_only ?? [])) as Record<string, unknown>;
  if ('summary' in manager) mismatches.push('manager received a summary');
  const rifOwner = summaryOf('rif_owner');
  if (rifOwner?.sites.some((site) => site.siteId === atlasOne || site.siteId === atlasTwo)) mismatches.push('second tenant sees Atlas sites');
  return { checked: true, reason: null, mismatches };
}

describe.skipIf(selected === undefined)('dashboard dataset profiles', () => {
  it('measures the dashboard on the selected deterministic profile', async () => {
    const profileName = selected as ProfileName;
    const profile = profiles[profileName];
    const harness = await startCustomerPostgres({ isolation: 'cluster', runtimeConnections: 4, trackPlanning: true });
    try {
      await harness.admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
      const hostStart = hostState();
      const seedStarted = performance.now();
      if (profileName === 'tiny') await seedTinyPayments(harness.admin);
      else await seedPayments(harness.admin, anchor, profile, profile.windowShare);
      await seedDashboardActors(harness.admin, anchor);
      await harness.admin`ANALYZE`;
      const seedMs = Math.round(performance.now() - seedStarted);
      const facts = await datasetFacts(harness.admin);
      const context = {
        admin: harness.admin,
        database: harness.database,
        freshDatabase: () => runtimeDatabase(harness),
        dataset: profileName,
        scale,
        statistics: true,
      };
      const lifecycle = await measureDashboardLifecycle(context);
      const concurrency = await measureDashboardLadder(context, lifecycle.references, ladder);
      const statements = await measureDashboardStatements(harness.admin, harness.database, scale.warmRuns);
      const explicit = profileName === 'tiny' ? await tinyExpectations(harness.admin, lifecycle.delivered) : undefined;
      const failures = [
        ...dashboardAcceptanceFailures(lifecycle, concurrency, statements),
        ...(explicit?.mismatches.map((mismatch) => `explicit expectation: ${mismatch}`) ?? []),
      ];
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        profile: profileName,
        profile_definition: profile,
        anchor: anchor.toISOString(),
        scale,
        ladder,
        dataset: facts,
        seed_ms: seedMs,
        host: { cpus: cpus().length, total_memory_mib: Math.round(totalmem() / (1024 * 1024)), start: hostStart, end: hostState() },
        explicit_expectations: explicit ?? null,
        dashboard: lifecycle,
        dashboard_concurrency: concurrency,
        dashboard_statements: statements,
        dashboard_acceptance: { mode, passed: failures.length === 0, failures },
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      if (failures.length > 0) {
        process.stderr.write(`DASHBOARD ACCEPTANCE FAILED (${mode} mode)\n${failures.map((failure) => `  ${failure}`).join('\n')}\n`);
        if (mode === 'acceptance') expect(failures).toEqual([]);
      }
      expect(Number(facts?.atlas_payments)).toBeGreaterThanOrEqual(profile.payments);
    } finally {
      await harness.close();
    }
  });
});
