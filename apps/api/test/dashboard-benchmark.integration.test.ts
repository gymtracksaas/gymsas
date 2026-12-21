import { createHash } from 'node:crypto';

import { sql } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { PostgresJsTransaction } from 'drizzle-orm/postgres-js';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { FinancialReadService } from '../src/payments/financial-read.service.js';
import { MembershipDeadlinesService } from '../src/membership-deadlines/membership-deadlines.service.js';
import { classifyUnexpectedException } from '../src/telemetry/telemetry.errors.js';
import { boundaries, modelOracle } from './performance/dashboard-calendar.js';
import { datasetFacts } from './performance/dashboard-dataset.js';
import { compareSummary, loadSummaryOracle } from './performance/dashboard-oracle.js';
import {
  inspectDashboard,
  inspectDashboardEntry,
  seedDashboardActors,
  summarizeObservations,
  type ServiceFactories,
} from './performance/dashboard-scenarios.js';
import { isLedgerActivityQuery } from './performance/ledger-benchmark.js';
import {
  authorizationEvents,
  profileEvents,
  rebuildDashboardCashProjection,
  seedPayments,
  seedTinyPayments,
  siteClockVerdict,
  type ClockVerdict,
} from './performance/perf-seed.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOne, atlasTwo } = customerFixture;

type Tx = Parameters<MembershipDeadlinesService['readPage']>[0];

class FaultyDeadlines extends MembershipDeadlinesService {
  static hooks: Partial<Record<'upcoming' | 'expired', (tx: Tx) => Promise<unknown>>> = {};
  static pairedHook: ((tx: Tx) => Promise<unknown>) | undefined;

  override async readPage(...args: Parameters<MembershipDeadlinesService['readPage']>) {
    const [tx, , filters] = args;
    const hook = FaultyDeadlines.hooks[filters.view as 'upcoming' | 'expired'];
    if (hook) await hook(tx);
    return super.readPage(...args);
  }

  override async readDashboardPreviews(...args: Parameters<MembershipDeadlinesService['readDashboardPreviews']>) {
    if (FaultyDeadlines.pairedHook) await FaultyDeadlines.pairedHook(args[0]);
    return super.readDashboardPreviews(...args);
  }
}

class FaultyFinancial extends FinancialReadService {
  static hook: ((tx: Tx) => Promise<unknown>) | undefined;

  override async readDashboardCashSummary(...args: Parameters<FinancialReadService['readDashboardCashSummary']>) {
    if (FaultyFinancial.hook) await FaultyFinancial.hook(args[0]);
    return super.readDashboardCashSummary(...args);
  }
}

const faulty: ServiceFactories = {
  deadlines: (database, rollout, gate) => new FaultyDeadlines(database, rollout, gate),
  financial: (database, rollout, gate) => new FaultyFinancial(database, rollout, gate),
};

const statementTimeout = (tx: Tx) => tx.execute(sql`SET LOCAL statement_timeout = '40ms'`).then(() => tx.execute(sql`SELECT pg_sleep(2)`));
const lockTimeout = (tx: Tx) => tx.execute(sql`SET LOCAL lock_timeout = '40ms'`).then(() => tx.execute(sql`SELECT count(*) FROM app.dashboard_cash_daily`));
const lockUnavailable = (tx: Tx) => tx.execute(sql`LOCK TABLE app.dashboard_cash_daily IN ACCESS SHARE MODE NOWAIT`);

let harness: CustomerPostgresHarness;
let clock: ClockVerdict = { safe: true };

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', runtimeConnections: 4, observer: true });
  clock = await siteClockVerdict(harness.admin);
  const seededAt = new Date();
  await seedTinyPayments(harness.admin, seededAt, false);
  await seedDashboardActors(harness.admin, seededAt, false);
  await rebuildDashboardCashProjection(harness.admin);
}, 60_000);

afterAll(async () => {
  FaultyDeadlines.hooks = {};
  FaultyDeadlines.pairedHook = undefined;
  FaultyFinancial.hook = undefined;
  await harness?.close();
});

afterEach(() => {
  FaultyDeadlines.hooks = {};
  FaultyDeadlines.pairedHook = undefined;
  FaultyFinancial.hook = undefined;
});

function inspect(actor: string, factories?: ServiceFactories) {
  return inspectDashboard(harness.admin, harness.database, actor, factories);
}

async function holdLock() {
  let release: () => void = () => undefined;
  const released = new Promise<void>((resolve) => { release = resolve; });
  let locked: () => void = () => undefined;
  const ready = new Promise<void>((resolve) => { locked = resolve; });
  const holder = harness.admin.begin(async (tx) => {
    await tx.unsafe('LOCK TABLE app.dashboard_cash_daily IN ACCESS EXCLUSIVE MODE');
    locked();
    await released;
  });
  await ready;
  return async () => {
    release();
    await holder;
  };
}

describe('dashboard timing observations', () => {
  function deferred<T>() {
    let resolve!: (value: T) => void;
    const promise = new Promise<T>((done) => { resolve = done; });
    return { promise, resolve };
  }

  it('records workspace delivery before the first widget and the first widget before completion', async () => {
    const { observation, verification } = await inspect('owner');
    expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
    expect(observation).toMatchObject({ verdict: 'complete', sections_emitted: 3, sections_populated: 3 });
    expect(observation.stream_start_ms).toEqual(expect.any(Number));
    expect(observation.workspace_delivery_ms).toEqual(expect.any(Number));
    expect(observation.identity_bind_ms).toEqual(expect.any(Number));
    expect(observation.credential_gate_ms).toEqual(expect.any(Number));
    expect(observation.dashboard_entry_ms).toBeNull();
    expect(observation.customer_workspace_ms).toEqual(expect.any(Number));
    expect(observation.first_section_ms).toEqual(expect.any(Number));
    expect(observation.upcoming_ms).toEqual(expect.any(Number));
    expect(observation.expired_ms).toEqual(expect.any(Number));
    expect(observation.deadlines_pair_ms).toBeNull();
    expect(observation.upcoming_delivery_ms).toEqual(expect.any(Number));
    expect(observation.expired_delivery_ms).toEqual(expect.any(Number));
    expect(observation.stream_start_ms!).toBeLessThanOrEqual(observation.workspace_delivery_ms!);
    expect(observation.workspace_delivery_ms!).toBeLessThanOrEqual(observation.first_section_ms!);
    expect(observation.first_section_ms!).toBeLessThanOrEqual(observation.wall_ms);
    expect(observation.upcoming_delivery_ms!).toBeLessThanOrEqual(observation.expired_delivery_ms!);
    expect(observation.expired_delivery_ms!).toBeLessThanOrEqual(observation.wall_ms);
  });

  it.each([
    ['summary_only_role', { upcoming_ms: null, expired_ms: null, deadlines_pair_ms: null, upcoming_delivery_ms: null, expired_delivery_ms: null, sections_emitted: 1 }],
    ['manager_deadlines_only', { cash_ms: null, deadlines_pair_ms: null, sections_emitted: 2 }],
  ] as const)('measures the workspace and first widget timing for %s', async (actor, expected) => {
    const { observation, verification } = await inspect(actor);
    expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
    expect(observation).toMatchObject({ verdict: 'complete', ...expected });
    expect(observation.stream_start_ms).toEqual(expect.any(Number));
    expect(observation.workspace_delivery_ms).toEqual(expect.any(Number));
    expect(observation.first_section_ms).toEqual(expect.any(Number));
    expect(observation.customer_workspace_ms).toEqual(expect.any(Number));
    expect(observation.dashboard_entry_ms).toBeNull();
    if (actor === 'manager_deadlines_only') {
      expect(observation.upcoming_delivery_ms).toEqual(expect.any(Number));
      expect(observation.expired_delivery_ms).toEqual(expect.any(Number));
      expect(observation.upcoming_delivery_ms!).toBeLessThanOrEqual(observation.expired_delivery_ms!);
    } else {
      expect(observation.upcoming_delivery_ms).toBeNull();
      expect(observation.expired_delivery_ms).toBeNull();
    }
    expect(observation.workspace_delivery_ms!).toBeLessThanOrEqual(observation.first_section_ms!);
    expect(observation.first_section_ms!).toBeLessThanOrEqual(observation.wall_ms);
  });

  it('records the paired deadline operation and separate non-null deliveries for complete actors', async () => {
    const previous = process.env.GYMTRACK_PERF_DEADLINE_READS;
    process.env.GYMTRACK_PERF_DEADLINE_READS = 'paired';
    try {
      const owner = await inspect('owner');
      expect(owner.verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
      expect(owner.observation).toMatchObject({
        verdict: 'complete',
        sections_emitted: 3,
        sections_populated: 3,
        upcoming_ms: null,
        expired_ms: null,
        deadlines_pair_ms: expect.any(Number),
        upcoming_delivery_ms: expect.any(Number),
        expired_delivery_ms: expect.any(Number),
        statements: 7,
      });
      expect(owner.observation.upcoming_delivery_ms!).toBeLessThanOrEqual(owner.observation.expired_delivery_ms!);
      expect(owner.observation.expired_delivery_ms!).toBeLessThanOrEqual(owner.observation.wall_ms);
      const manager = await inspect('manager_deadlines_only');
      expect(manager.observation).toMatchObject({
        verdict: 'complete',
        upcoming_ms: null,
        expired_ms: null,
        deadlines_pair_ms: expect.any(Number),
        upcoming_delivery_ms: expect.any(Number),
        expired_delivery_ms: expect.any(Number),
        statements: 4,
      });
      const summaryOnly = await inspect('summary_only_role');
      expect(summaryOnly.observation).toMatchObject({
        verdict: 'complete',
        deadlines_pair_ms: null,
        upcoming_delivery_ms: null,
        expired_delivery_ms: null,
        statements: 3,
      });
      const summary = summarizeObservations([owner.observation, manager.observation, summaryOnly.observation]);
      expect(summary.deadlines_pair.samples).toBe(2);
      expect(summary.upcoming_delivery.samples).toBe(2);
      expect(summary.expired_delivery.samples).toBe(2);
    } finally {
      if (previous === undefined) delete process.env.GYMTRACK_PERF_DEADLINE_READS;
      else process.env.GYMTRACK_PERF_DEADLINE_READS = previous;
    }
  });

  it('records a recovered paired failure separately while an unrecovered paired timeout stays degraded', async () => {
    const previous = process.env.GYMTRACK_PERF_DEADLINE_READS;
    process.env.GYMTRACK_PERF_DEADLINE_READS = 'paired';
    try {
      FaultyDeadlines.pairedHook = (tx) => tx.execute(sql`SELECT 1 / 0`);
      const recovered = await inspect('owner', faulty);
      expect(recovered.verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
      expect(recovered.observation).toMatchObject({
        verdict: 'complete',
        sections_emitted: 3,
        sections_populated: 3,
        sections_degraded: [],
        section_failures: [],
        recoveries: [{
          section: 'deadlines',
          operation: 'dashboard_deadlines_pair',
          category: 'unknown_database_failure',
          sqlstate: '22012',
          recovered_by: ['dashboard_upcoming', 'dashboard_expired'],
        }],
      });
      FaultyDeadlines.pairedHook = statementTimeout;
      const degraded = await inspect('owner', faulty);
      expect(degraded.observation).toMatchObject({
        verdict: 'partial',
        sections_emitted: 3,
        sections_populated: 1,
        sections_degraded: ['upcoming', 'expired'],
        section_failures: [{
          section: 'deadlines',
          operation: 'dashboard_deadlines_pair',
          category: 'statement_timeout',
          sqlstate: '57014',
        }],
        recoveries: [],
      });
    } finally {
      FaultyDeadlines.pairedHook = undefined;
      if (previous === undefined) delete process.env.GYMTRACK_PERF_DEADLINE_READS;
      else process.env.GYMTRACK_PERF_DEADLINE_READS = previous;
    }
  });

  it.each(['denied_foreign_organization', 'summary_only_foreign_organization', 'revoked_staff_membership'])(
    'exposes no workspace timing for denied actor %s',
    async (actor) => {
      const { observation, sections, verification } = await inspect(actor);
      expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
      expect(sections).toEqual([]);
      expect(observation).toMatchObject({
        verdict: 'expected_denial',
        sections_emitted: 0,
        workspace_delivery_ms: null,
        stream_start_ms: null,
        first_section_ms: null,
        dashboard_entry_ms: null,
        deadlines_pair_ms: null,
        upcoming_delivery_ms: null,
        expired_delivery_ms: null,
      });
    },
  );

  it.each([
    ['direct_login_chooser', 'choose'],
    ['direct_login_provisioning', 'start'],
    ['direct_login_admin', 'admin'],
  ] as const)('measures direct login separately for %s', async (actor, expectedRoute) => {
    const { observation, route, verification } = await inspectDashboardEntry(harness.database, actor);
    expect(route).toBe(expectedRoute);
    expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
    expect(observation).toMatchObject({
      actor,
      verdict: 'complete',
      sections_emitted: 0,
      sections_populated: 0,
      sections_degraded: [],
      section_failures: [],
      workspace_delivery_ms: null,
      first_section_ms: null,
      customer_workspace_ms: null,
      upcoming_ms: null,
      expired_ms: null,
      deadlines_pair_ms: null,
      upcoming_delivery_ms: null,
      expired_delivery_ms: null,
      cash_ms: null,
    });
    expect(observation.stream_start_ms).toEqual(expect.any(Number));
    expect(observation.identity_bind_ms).toEqual(expect.any(Number));
    expect(observation.credential_gate_ms).toEqual(expect.any(Number));
    expect(observation.dashboard_entry_ms).toEqual(expect.any(Number));
    expect(observation.dashboard_entry_ms!).toBeLessThanOrEqual(observation.stream_start_ms!);
    expect(observation.stream_start_ms!).toBeLessThanOrEqual(observation.wall_ms);
  });

  it('reports null timing fields and zero-sample summaries when an operation is missing', async () => {
    const explicit = await inspect('owner');
    const denied = await inspect('denied_foreign_organization');
    const direct = await inspectDashboardEntry(harness.database, 'direct_login_chooser');
    expect(explicit.observation.dashboard_entry_ms).toBeNull();
    expect(denied.observation.workspace_delivery_ms).toBeNull();
    expect(direct.observation.workspace_delivery_ms).toBeNull();
    expect(direct.observation.customer_workspace_ms).toBeNull();
    const explicitSummary = summarizeObservations([explicit.observation, denied.observation]);
    expect(explicitSummary.stream_start.samples).toBe(1);
    expect(explicitSummary.stream_start.p50_ms).toEqual(expect.any(Number));
    expect(explicitSummary.workspace_delivery.samples).toBe(1);
    expect(explicitSummary.workspace_delivery.p50_ms).toEqual(expect.any(Number));
    expect(explicitSummary.deadlines_pair).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(explicitSummary.upcoming_delivery.samples).toBe(1);
    expect(explicitSummary.expired_delivery.samples).toBe(1);
    expect(explicitSummary.dashboard_entry).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(explicitSummary.customer_workspace.samples).toBe(2);
    expect(explicitSummary.identity_bind.samples).toBe(2);
    expect(explicitSummary.credential_gate.samples).toBe(2);
    const directSummary = summarizeObservations([direct.observation]);
    expect(directSummary.dashboard_entry.samples).toBe(1);
    expect(directSummary.dashboard_entry.p50_ms).toEqual(expect.any(Number));
    expect(directSummary.workspace_delivery).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(directSummary.customer_workspace).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(directSummary.deadlines_pair).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(directSummary.upcoming_delivery).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(directSummary.expired_delivery).toEqual({ samples: 0, p50_ms: null, p95_ms: null, max_ms: null });
    expect(directSummary.identity_bind.samples).toBe(1);
    expect(directSummary.credential_gate.samples).toBe(1);
  });

  it('keeps workspace delivery ahead of an intentionally held cash summary', async () => {
    let clock = 1_000;
    const now = vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const entered = deferred<void>();
    const release = deferred<void>();
    FaultyFinancial.hook = async () => {
      entered.resolve();
      await release.promise;
    };
    try {
      const pending = inspect('owner', faulty);
      await entered.promise;
      clock += 5_000;
      release.resolve();
      const { observation, verification } = await pending;
      expect(observation.verdict).toBe('complete');
      expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
      expect(observation.workspace_delivery_ms).toBe(0);
      expect(observation.first_section_ms).toBe(0);
      expect(observation.cash_ms).toEqual(expect.any(Number));
      expect(observation.cash_ms!).toBeGreaterThanOrEqual(5_000);
      expect(observation.wall_ms).toBeGreaterThanOrEqual(5_000);
    } finally {
      release.resolve();
      FaultyFinancial.hook = undefined;
      now.mockRestore();
    }
  });
});

describe('dashboard section failure attribution through the real service', () => {
  it.each([
    { path: 'success', failFirst: false, updates: 1, verdict: 'complete' },
    { path: 'rollback', failFirst: true, updates: 2, verdict: 'partial' },
  ])('sets the deadline timeout $updates time(s) across nested sections on $path', async ({ failFirst, updates, verdict }) => {
    const dialect = new PgDialect();
    const executed = vi.spyOn(PostgresJsTransaction.prototype, 'execute');
    const monotonicClock = vi.spyOn(performance, 'now').mockReturnValue(1_000);
    try {
      if (failFirst) FaultyDeadlines.hooks.upcoming = statementTimeout;
      const { observation } = await inspect('owner', faulty);
      expect(observation.verdict).toBe(verdict);
      const deadlineUpdates = executed.mock.calls.filter(([query]) => {
        if (typeof query === 'string') return false;
        const parsed = dialect.sqlToQuery(query.getSQL());
        return parsed.sql === "SET LOCAL statement_timeout = '2000ms'" && parsed.params.length === 0;
      });
      expect(deadlineUpdates).toHaveLength(updates);
    } finally {
      monotonicClock.mockRestore();
      executed.mockRestore();
    }
  });

  it('records a request with zero database failures as complete', async () => {
    const { observation } = await inspect('owner');
    expect(observation).toMatchObject({ verdict: 'complete', sections_emitted: 3, sections_populated: 3, sections_degraded: [], section_failures: [] });
  });

  it.each([
    ['upcoming', 'upcoming', 'dashboard_upcoming'],
    ['expired', 'expired', 'dashboard_expired'],
  ] as const)('attributes a %s statement timeout while the other sections still succeed', async (_name, view, operation) => {
    FaultyDeadlines.hooks[view] = statementTimeout;
    const { observation, sections } = await inspect('owner', faulty);
    expect(observation.verdict).toBe('partial');
    expect(observation.section_failures).toEqual([{ section: view, operation, category: 'statement_timeout', sqlstate: '57014' }]);
    expect(observation).toMatchObject({ sections_emitted: 3, sections_populated: 2, sections_degraded: [view] });
    expect(JSON.stringify(observation)).not.toContain('pg_sleep');
    expect(sections).toHaveLength(3);
  });

  it('attributes a cash-summary timeout after successful deadline sections', async () => {
    FaultyFinancial.hook = statementTimeout;
    const { observation } = await inspect('owner', faulty);
    expect(observation.section_failures).toEqual([{ section: 'summary', operation: 'dashboard_cash_summary', category: 'statement_timeout', sqlstate: '57014' }]);
    expect(observation).toMatchObject({ verdict: 'partial', sections_populated: 2, sections_degraded: ['summary'] });
  });

  it('keeps every degraded section of one request', async () => {
    FaultyDeadlines.hooks.upcoming = statementTimeout;
    const release = await holdLock();
    FaultyFinancial.hook = lockTimeout;
    try {
      const { observation } = await inspect('owner', faulty);
      expect(observation.section_failures.map((failure) => `${failure.section}:${failure.category}`)).toEqual(['upcoming:statement_timeout', 'summary:lock_timeout']);
      expect(observation).toMatchObject({ verdict: 'partial', sections_populated: 1, sections_degraded: ['upcoming', 'summary'] });
    } finally {
      await release();
    }
  });

  it('distinguishes lock unavailable from lock timeout', async () => {
    const release = await holdLock();
    FaultyFinancial.hook = lockUnavailable;
    try {
      const { observation } = await inspect('owner', faulty);
      expect(observation.section_failures).toEqual([{ section: 'summary', operation: 'dashboard_cash_summary', category: 'lock_unavailable', sqlstate: '55P03' }]);
    } finally {
      await release();
    }
  });

  it('distinguishes an explicit cancellation from a statement timeout', async () => {
    FaultyFinancial.hook = (tx) => tx.execute(sql`SELECT pg_sleep(30) /* cancel-me */`);
    const request = inspect('owner', faulty);
    await vi.waitFor(async () => {
      const rows = await harness.admin<{ cancelled: boolean }[]>`
        SELECT pg_cancel_backend(pid) AS cancelled FROM pg_stat_activity
        WHERE usename = 'gymtrack_runtime' AND state = 'active' AND query LIKE '%cancel-me%' AND pid <> pg_backend_pid()`;
      expect(rows.filter((row) => row.cancelled).length).toBeGreaterThan(0);
    }, { timeout: 10_000, interval: 50 });
    const { observation } = await request;
    expect(observation.section_failures).toEqual([{ section: 'summary', operation: 'dashboard_cash_summary', category: 'user_cancellation', sqlstate: '57014' }]);
  });

  it('serves the next request correctly after a failed section on the same pool', async () => {
    FaultyDeadlines.hooks.upcoming = statementTimeout;
    expect((await inspect('owner', faulty)).observation.verdict).toBe('partial');
    FaultyDeadlines.hooks = {};
    const next = await inspect('owner');
    expect(next.observation).toMatchObject({ verdict: 'complete', section_failures: [], sections_populated: 3 });
    expect(next.verification).toMatchObject({ mismatches: [], foreign_identifiers: [] });
  });

  it('classifies an admission failure before the first section', async () => {
    const gate = new CredentialGateService(harness.database);
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const started: Promise<void>[] = [];
    const holders = Array.from({ length: 4 }, () => {
      let begun: () => void = () => undefined;
      started.push(new Promise<void>((resolve) => { begun = resolve; }));
      return gate.withAllowedIdentityRead({ id: customerFixture.atlasOwner }, async () => {
        begun();
        await held;
      }, { acquisitionTimeoutMs: 10_000, statementTimeoutMs: 10_000, lockTimeoutMs: 2_000, signal: new AbortController().signal });
    });
    try {
      await Promise.all(started);
      const { observation } = await inspect('owner');
      expect(observation).toMatchObject({
        verdict: 'unexpected_failure',
        failure: { category: 'credential_unavailable', cause: 'admission_deadline' },
        failure_phase: 'admission',
        sections_emitted: 0,
      });
      expect(observation.section_failures).toEqual([{ section: 'transaction', operation: 'identity_read', category: 'admission_deadline', code: 'ETIMEDOUT' }]);
    } finally {
      release();
      await Promise.all(holders);
    }
  });
});

describe('ledger lock wait and cancellation probe', () => {
  it('observes the blocked ledger query and cancels it with SQLSTATE 57014', async () => {
    const financial = new FinancialReadService(
      harness.database,
      RbacRolloutState.disabled(),
      new CredentialGateService(harness.database),
    );
    let locked: () => void = () => undefined;
    const ready = new Promise<void>((resolve) => { locked = resolve; });
    let release: () => void = () => undefined;
    const held = new Promise<void>((resolve) => { release = resolve; });
    const holder = harness.observer!.begin(async (tx) => {
      await tx`LOCK TABLE app.payments IN ACCESS EXCLUSIVE MODE`;
      locked();
      await held;
    });
    await ready;
    const request = financial.payments(
      { id: customerFixture.atlasOwner },
      atlas,
      { limit: 25, offset: 0, receivedFrom: '2026-12-01' },
    ).then(() => null, (error: unknown) => error);
    try {
      const waiting = await vi.waitFor(async () => {
        const rows = await harness.admin<{ pid: number; query: string }[]>`
          SELECT pid, query FROM pg_stat_activity
          WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND state = 'active'
            AND wait_event_type = 'Lock' AND query ~* 'ledger_page'
          ORDER BY query_start LIMIT 1`;
        const row = rows[0];
        if (!row) throw new Error('The blocked ledger query is not waiting yet');
        return row;
      }, { timeout: 2_000, interval: 10 });
      expect(isLedgerActivityQuery(waiting.query)).toBe(true);
      expect(waiting.query).toMatch(/ledger_page/i);
      const [cancelled] = await harness.admin<{ cancelled: boolean }[]>`
        SELECT pg_cancel_backend(${waiting.pid}) AS cancelled`;
      expect(cancelled?.cancelled).toBe(true);
      const error = await request;
      expect(error).not.toBeNull();
      expect(classifyUnexpectedException(error).pgCode).toBe('57014');
    } finally {
      release();
      await holder;
    }
  });
});

describe('summary-only authorization through the runtime role and row-level security', () => {
  const events = [...profileEvents, ...authorizationEvents];
  const names = new Map([[atlasOne, 'Atlas One'], [atlasTwo, 'Atlas Two']]);

  async function summaryOf(actor: string) {
    const result = await inspect(actor);
    return { ...result, summary: (Object.assign({}, ...result.sections) as { summary?: Parameters<typeof compareSummary>[0] }).summary };
  }

  it('reports receipts and reversals for the assigned site only, from a payment whose period belongs to another site', async (context) => {
    if (!clock.safe) context.skip(clock.reason);
    const { summary, verification, observation } = await summaryOf('summary_only_role');
    expect(observation).toMatchObject({ verdict: 'complete', sections_emitted: 1, sections_populated: 1 });
    expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
    expect(summary).toBeDefined();
    const model = modelOracle(events, [atlasOne], new Date(), 'Africa/Casablanca', names);
    expect(compareSummary(summary as Parameters<typeof compareSummary>[0], model)).toEqual([]);
    expect(compareSummary(summary as Parameters<typeof compareSummary>[0], await loadSummaryOracle(harness.admin, atlas, [atlasOne]))).toEqual([]);
    expect(summary?.sites.map((site) => site.siteId)).toEqual([atlasOne]);
  });

  it('counts the assigned-site receipt whose membership period belongs to an inaccessible site and hides the reverse', async (context) => {
    if (!clock.safe) context.skip(clock.reason);
    const crossPeriod = authorizationEvents.find((event) => event.collectedSite === atlasOne && event.periodSite === atlasTwo);
    const hidden = authorizationEvents.find((event) => event.collectedSite === atlasTwo && event.periodSite === atlasOne);
    expect(crossPeriod && hidden).toBeTruthy();
    const { summary } = await summaryOf('summary_only_role');
    const siteOne = summary?.sites.find((site) => site.siteId === atlasOne);
    const withCross = modelOracle(events, [atlasOne], new Date(), 'Africa/Casablanca', names).sites.get(atlasOne)?.month.net ?? 0n;
    const withoutCross = modelOracle(events.filter((event) => event !== crossPeriod), [atlasOne], new Date(), 'Africa/Casablanca', names).sites.get(atlasOne)?.month.net ?? 0n;
    expect(withCross - withoutCross).toBe(BigInt(crossPeriod?.amount ?? 0));
    const reported: unknown = siteOne?.month.netAmountMinor;
    expect(BigInt(typeof reported === 'string' ? reported : '0')).toBe(withCross);
    expect(summary?.sites.some((site) => site.siteId === atlasTwo)).toBe(false);
  });

  it.each([
    ['summary_only_unassigned', 'an unassigned site'],
    ['summary_only_revoked_assignment', 'a revoked site assignment'],
  ])('returns an empty summary for %s (%s)', async (actor) => {
    const { summary, verification, observation } = await summaryOf(actor);
    expect(observation.verdict).toBe('complete');
    expect(summary).toMatchObject({ sites: [], assistants: [], month: { count: 0, netAmountMinor: '0', reversedCount: 0, reversedAmountMinor: '0' } });
    expect(verification.mismatches).toEqual([]);
  });

  it.each([
    ['summary_only_foreign_organization', 'a foreign organization'],
    ['revoked_staff_membership', 'a revoked staff membership'],
  ])('denies %s with the exact organization denial and no data', async (actor) => {
    const { observation, sections } = await inspect(actor);
    expect(observation).toMatchObject({ verdict: 'expected_denial', failure: { category: 'organization_denied', status: 403, code: 'FORBIDDEN' } });
    expect(sections).toEqual([]);
  });

  it('delivers no section to a role without the summary grant', async () => {
    const { observation, sections } = await inspect('no_summary_grant');
    expect(sections).toEqual([]);
    expect(observation).toMatchObject({ verdict: 'complete', sections_emitted: 0 });
  });

  it('does not leak between actors and tenants when the pool reuses connections', async (context) => {
    if (!clock.safe) context.skip(clock.reason);
    const order = ['owner', 'summary_only_role', 'rif_owner', 'summary_only_unassigned', 'site_restricted_summary_role', 'summary_only_role', 'owner'];
    const digests = new Map<string, string>();
    for (const actor of order) {
      const { observation, verification } = await inspect(actor);
      expect(observation.verdict).toBe('complete');
      expect(verification).toMatchObject({ mismatches: [], foreign_identifiers: [], detail_identifiers: [] });
      const previous = digests.get(actor);
      if (previous) expect(observation.digest).toBe(previous);
      digests.set(actor, observation.digest);
    }
  });

  it('verifies the declared effective permissions directly', async () => {
    const rows = await harness.admin<{ permission_key: string }[]>`
      SELECT p.permission_key FROM app.staff_memberships m
      JOIN app.staff_role_permissions p ON p.staff_role_id = m.custom_role_id
      WHERE m.organization_id = ${atlas} AND m.contact_email = 'perf.summary@atlas.test'`;
    expect(rows.map((row) => row.permission_key)).toEqual(['payments.summary.read']);
  });
});

describe('deterministic perf seeding with an explicit anchor', () => {
  it('produces identical facts, timestamps and digest for two preparations at the same anchor', async () => {
    const anchor = new Date('2026-03-15T12:00:00.000Z');
    const prepare = async () => {
      const prepared = await startCustomerPostgres({ isolation: 'cluster' });
      try {
        await seedPayments(prepared.admin, anchor, { members: 2, payments: 6 }, 0.005);
        await seedTinyPayments(prepared.admin, anchor, false);
        await seedDashboardActors(prepared.admin, anchor, false);
        await rebuildDashboardCashProjection(prepared.admin);
        const facts = await datasetFacts(prepared.admin, anchor);
        const payments = await prepared.admin<{
          id: string; received_at: Date; recorded_at: Date; amount_minor: string;
        }[]>`SELECT id::text, received_at, recorded_at, amount_minor::text
          FROM app.payments ORDER BY id`;
        const reversals = await prepared.admin<{ payment_id: string; reversed_at: Date }[]>`
          SELECT payment_id::text, reversed_at FROM app.payment_reversals ORDER BY payment_id`;
        const digest = createHash('sha256')
          .update(JSON.stringify({ facts, payments, reversals }))
          .digest('hex');
        return { facts, payments, reversals, digest };
      } finally {
        await prepared.close();
      }
    };

    const first = await prepare();
    const second = await prepare();

    expect(second.digest).toBe(first.digest);
    expect(second.facts).toEqual(first.facts);
    expect(second.payments).toEqual(first.payments);
    expect(second.reversals).toEqual(first.reversals);
    expect(first.facts.organizations[atlas]?.profile_payments).toBe(10);
    expect(first.facts.organizations[atlas]?.profile_window_payments).toBe(6);
  });
});

describe('reporting boundaries agree between PostgreSQL and the independent calendar model', () => {
  const references = [
    '2025-12-31T23:30:00Z', '2026-01-01T00:30:00Z', '2026-03-01T00:30:00Z', '2026-03-31T23:30:00Z', '2026-04-01T10:00:00Z',
    '2026-02-25T23:30:00Z', '2026-08-30T23:10:00Z', '2026-08-31T23:30:00Z', '2026-05-03T23:59:00Z', '2026-05-04T00:00:00Z',
  ];

  it.each(references)('matches at %s', async (reference) => {
    const [row] = await harness.admin<{ today: string; week: string; month: string }[]>`
      SELECT to_char(date_trunc('day', ${reference}::timestamptz AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS today,
        to_char(date_trunc('week', ${reference}::timestamptz AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS week,
        to_char(date_trunc('month', ${reference}::timestamptz AT TIME ZONE s.timezone), 'YYYY-MM-DD') AS month
      FROM app.sites s WHERE s.id = ${atlasOne}`;
    expect(row).toEqual(boundaries(new Date(reference), 'Africa/Casablanca'));
  });
});

describe('dataset facts use site-local reporting boundaries', () => {
  const rif = customerFixture.rif;
  const rifOnly = customerFixture.rifOnly;
  const fixed = [
    { key: 21, at: '2026-03-29T22:30:00Z', organization: atlas, site: atlasOne, records: [id(50), id(70)] },
    { key: 22, at: '2026-03-30T00:30:00Z', organization: atlas, site: atlasOne, records: [id(50), id(70)] },
    { key: 23, at: '2026-03-31T22:30:00Z', organization: atlas, site: atlasOne, records: [id(50), id(70)] },
    { key: 24, at: '2026-03-31T23:30:00Z', organization: atlas, site: atlasTwo, records: [id(51), id(71)] },
    { key: 25, at: '2026-04-01T08:00:00Z', organization: rif, site: rifOnly, records: [id(52), id(72)] },
  ];
  let factsHarness: CustomerPostgresHarness;

  beforeAll(async () => {
    factsHarness = await startCustomerPostgres({ isolation: 'template' });
    await factsHarness.admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      for (const row of fixed) {
        const [customer, membership] = row.records as [string, string];
        await tx`INSERT INTO app.membership_periods(id, organization_id, site_id, customer_id, membership_id,
            starts_on, ends_on_exclusive, due_date, price_minor, status)
          VALUES (${id(900 + row.key)}, ${row.organization}, ${row.site}, ${customer}, ${membership},
            date '2019-01-01' + ${row.key * 40}::int, date '2019-01-01' + ${row.key * 40 + 31}::int, date '2019-01-01' + ${row.key * 40}::int, 100, 'expected')`;
        await tx`INSERT INTO app.payments(id, organization_id, membership_period_id, amount_minor, received_at, recorded_at, recorded_by_auth_user_id, collected_site_id)
          VALUES (${id(950 + row.key)}, ${row.organization}, ${id(900 + row.key)}, 100, ${row.at}::timestamptz, ${row.at}::timestamptz, ${customerFixture.atlasOwner}, ${row.site})`;
      }
    });
    await rebuildDashboardCashProjection(factsHarness.admin);
  }, 60_000);

  afterAll(async () => {
    await factsHarness?.close();
  });

  it('counts the local day, week, month and window from the reference instant, not the UTC calendar', async () => {
    const facts = await datasetFacts(factsHarness.admin, new Date('2026-04-01T10:00:00Z'));
    const one = facts.sites.find((site) => site.site_id === atlasOne);
    const two = facts.sites.find((site) => site.site_id === atlasTwo);
    expect(one).toMatchObject({
      site_local_date: '2026-04-01', window_start: '2026-03-29T23:00:00Z', payments: 3, window_payments: 2,
      week_bucket_payments: 2, month_bucket_payments: 0, today_bucket_payments: 0,
    });
    expect(two).toMatchObject({ payments: 1, window_payments: 1, week_bucket_payments: 1, month_bucket_payments: 1, today_bucket_payments: 1 });
  });

  it('keeps the second tenant out of the primary tenant figures', async () => {
    const facts = await datasetFacts(factsHarness.admin, new Date('2026-04-01T10:00:00Z'));
    expect(facts.organizations[atlas]).toMatchObject({ payments: 4, window_payments: 3, month_bucket_payments: 1 });
    expect(facts.organizations[rif]).toMatchObject({ payments: 1, window_payments: 1, month_bucket_payments: 1 });
    expect(facts.total_payments).toBe(5);
  });

  it('moves the window start with the reference instant', async () => {
    const early = await datasetFacts(factsHarness.admin, new Date('2026-04-01T10:00:00Z'));
    const late = await datasetFacts(factsHarness.admin, new Date('2026-04-14T10:00:00Z'));
    const start = (value: typeof early) => value.sites.find((site) => site.site_id === atlasOne)?.window_start;
    expect(start(early)).toBe('2026-03-29T23:00:00Z');
    expect(start(late)).toBe('2026-03-31T23:00:00Z');
    expect(late.sites.find((site) => site.site_id === atlasOne)?.window_payments).toBe(0);
  });

  it('reports a reversal inside the window by whether its receipt is recent or historical', async () => {
    await factsHarness.admin.begin(async (tx) => {
      await tx`SET LOCAL session_replication_role = replica`;
      await tx`INSERT INTO app.payment_reversals(organization_id, payment_id, reversed_by_auth_user_id, reason, reversed_at) VALUES
        (${atlas}, ${id(950 + 21)}, ${customerFixture.atlasOwner}, 'historical receipt reversed in window', '2026-03-31T09:00:00Z'),
        (${atlas}, ${id(950 + 22)}, ${customerFixture.atlasOwner}, 'recent receipt reversed in window', '2026-03-31T10:00:00Z')`;
    });
    await rebuildDashboardCashProjection(factsHarness.admin);
    const facts = await datasetFacts(factsHarness.admin, new Date('2026-04-01T10:00:00Z'));
    expect(facts.sites.find((site) => site.site_id === atlasOne)).toMatchObject({
      reversals: 2, window_reversals: 2, window_reversals_of_window_receipts: 1, window_reversals_of_historical_receipts: 1,
    });
  });
});
