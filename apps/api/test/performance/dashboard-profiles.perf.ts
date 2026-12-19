import { readFileSync, writeFileSync } from 'node:fs';
import { cpus, totalmem } from 'node:os';

import { customerFixture, startCustomerPostgres, type CustomerPostgresHarness } from '../support/customer-postgres-harness.js';
import { modelOracle } from './dashboard-calendar.js';
import { compareSummary, loadSummaryOracle } from './dashboard-oracle.js';
import { datasetFacts, profileDistributionFailures, profiles } from './dashboard-dataset.js';
import {
  dashboardAcceptanceFailures,
  measureDashboardLadder,
  measureDashboardLifecycle,
  measureDashboardStatements,
  seedDashboardActors,
} from './dashboard-scenarios.js';
import { parsePerfConfig } from './perf-config.js';
import { clockCrossings, extraSqlFingerprint, runProvenance, siteClock } from './perf-provenance.js';
import {
  authorizationEvents,
  profileEvents,
  rebuildDashboardCashProjection,
  seedPayments,
  seedTinyPayments,
  waitForSafeLocalTime,
} from './perf-seed.js';
import { hostState } from './perf-stats.js';
import { perfAnchor, runtimeDatabase } from './perf-support.js';
import { measureRegisterWrites } from './perf-write.js';

const config = parsePerfConfig(process.env);
const selected = config.profile;
const { atlasOne, atlasTwo } = customerFixture;
const timeZone = 'Africa/Casablanca';

async function tinyExpectations(admin: CustomerPostgresHarness['admin'], delivered: Record<string, object[]>, reference: Date) {
  const mismatches: string[] = [];
  const names = new Map((await admin<{ id: string; name: string }[]>`SELECT id, name FROM app.sites WHERE id IN (${atlasOne}, ${atlasTwo})`).map((row) => [row.id, row.name]));
  const events = [...profileEvents, ...authorizationEvents];
  const summaryOf = (actor: string) => (Object.assign({}, ...(delivered[actor] ?? [])) as { summary?: Parameters<typeof compareSummary>[0] }).summary;
  const expectations: [string, readonly string[] | null][] = [
    ['owner', null],
    ['site_restricted_summary_role', [atlasOne]],
    ['summary_only_role', [atlasOne]],
  ];
  for (const [actor, visible] of expectations) {
    const summary = summaryOf(actor);
    if (!summary) {
      mismatches.push(`${actor}: summary missing`);
      continue;
    }
    mismatches.push(...compareSummary(summary, modelOracle(events, visible, reference, timeZone, names)).map((mismatch) => `${actor} ${mismatch}`));
  }
  if ('summary' in Object.assign({}, ...(delivered.manager_deadlines_only ?? []))) mismatches.push('manager received a summary');
  const rifOwner = summaryOf('rif_owner');
  if (!rifOwner) mismatches.push('rif_owner: summary missing');
  else {
    mismatches.push(...compareSummary(rifOwner, await loadSummaryOracle(admin, customerFixture.rif, null)));
    if (rifOwner.sites.some((site) => site.siteId === atlasOne || site.siteId === atlasTwo)) mismatches.push('second tenant sees primary-tenant sites');
  }
  return { checked: true, mismatches };
}

describe.skipIf(selected === undefined)('dashboard dataset profiles', () => {
  it('measures the dashboard on the selected deterministic profile', async () => {
    const profileName = selected as keyof typeof profiles;
    const profile = profiles[profileName];
    const harness = await startCustomerPostgres({ isolation: 'cluster', runtimeConnections: 4, trackPlanning: true });
    try {
      await harness.admin`CREATE EXTENSION IF NOT EXISTS pg_stat_statements`;
      await waitForSafeLocalTime(harness.admin);
      const hostStart = hostState();
      const clockStart = await siteClock(harness.admin);
      const seedStarted = performance.now();
      const seededAt = perfAnchor();
      if (profileName === 'tiny') await seedTinyPayments(harness.admin, seededAt);
      else await seedPayments(harness.admin, seededAt, profile, profile.windowShare);
      await seedDashboardActors(harness.admin, seededAt);
      const extraSql = process.env.GYMTRACK_PERF_EXTRA_SQL;
      if (extraSql) await harness.admin.unsafe(readFileSync(extraSql, 'utf8'));
      await rebuildDashboardCashProjection(harness.admin);
      await harness.admin`ANALYZE`;
      const seedMs = Math.round(performance.now() - seedStarted);
      const facts = await datasetFacts(harness.admin, seededAt);
      const distribution = profileDistributionFailures(profileName, profile, facts, { timeZone });
      const effectiveScale = { ...config.scale, members: profile.members, payments: profile.payments };
      const context = {
        admin: harness.admin,
        database: harness.database,
        freshDatabase: () => runtimeDatabase(harness),
        dataset: profileName,
        scale: effectiveScale,
        statistics: true,
      };
      const lifecycle = await measureDashboardLifecycle(context);
      const concurrency = await measureDashboardLadder(context, lifecycle.references, config.ladder);
      const statements = await measureDashboardStatements(harness.admin, harness.database, config.scale.warmRuns);
      const explicit = profileName === 'tiny' ? await tinyExpectations(harness.admin, lifecycle.delivered, new Date(facts.reference_time)) : undefined;
      const writePlans = await measureRegisterWrites(harness, config.scale);
      const clockEnd = await siteClock(harness.admin);
      const failures = [
        ...distribution.map((failure) => `dataset: ${failure}`),
        ...clockCrossings(clockStart, clockEnd),
        ...dashboardAcceptanceFailures(lifecycle, concurrency, statements, { warmRuns: config.scale.warmRuns, ladder: config.ladder, statements: true }),
        ...(explicit?.mismatches.map((mismatch) => `explicit expectation: ${mismatch}`) ?? []),
      ];
      const report = {
        revision: process.env.GYMTRACK_PERF_REVISION ?? 'working-tree',
        profile: profileName,
        profile_definition: profile,
        anchor: seededAt.toISOString(),
        provenance: await runProvenance(harness.admin, {
          mode: config.mode, scale: effectiveScale, ladder: config.ladder, profile: profileName,
          anchor: seededAt.toISOString(), extra_sql: extraSqlFingerprint(extraSql),
          deadline_reads: lifecycle.deadline_reads,
        }),
        scale: effectiveScale,
        ladder: config.ladder,
        dataset: facts,
        dataset_distribution_failures: distribution,
        seed_ms: seedMs,
        host: { cpus: cpus().length, total_memory_mib: Math.round(totalmem() / (1024 * 1024)), start: hostStart, end: hostState() },
        site_clock: { start: clockStart, end: clockEnd },
        explicit_expectations: explicit ?? null,
        dashboard: lifecycle,
        dashboard_concurrency: concurrency,
        dashboard_statements: statements,
        write_plans: writePlans,
        dashboard_acceptance: { mode: config.mode, passed: failures.length === 0, failures },
      };
      const output = process.env.GYMTRACK_PERF_OUTPUT;
      if (output) writeFileSync(output, `${JSON.stringify(report, null, 2)}\n`);
      if (failures.length > 0) {
        process.stderr.write(`DASHBOARD ACCEPTANCE FAILED (${config.mode} mode)\n${failures.map((failure) => `  ${failure}`).join('\n')}\n`);
        if (config.mode === 'acceptance') expect(failures).toEqual([]);
      }
    } finally {
      await harness.close();
    }
  });
});
