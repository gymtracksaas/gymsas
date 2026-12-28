import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import * as scopeModule from '../customer-domain/scope/customer-scope.js';
import type { DatabaseService } from '../database/database.service.js';
import type { MembershipDeadlinesService } from '../membership-deadlines/membership-deadlines.service.js';
import { FinancialReadService } from '../payments/financial-read.service.js';
import { setActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';
import { DashboardOverviewService, dashboardEntryDecision, orderedDelivery } from './dashboard-overview.service.js';

function statementTimeoutMs(dialect: PgDialect, query: SQL): string {
  const parsed = dialect.sqlToQuery(query);
  expect(parsed.params).toEqual([]);
  const match = /^SET LOCAL statement_timeout = '(\d+)ms'$/.exec(parsed.sql);
  if (!match?.[1]) throw new Error(`Unexpected timeout SQL: ${parsed.sql}`);
  return match[1];
}

const ORGANIZATION = '00000000-0000-4000-8000-000000000001';

type PreviewRead = (tx: unknown, scope: unknown, filter: { view: string }) => Promise<unknown>;

function deadlineReads(readPreviewPage: PreviewRead): MembershipDeadlinesService {
  return {
    readPreviewPage,
    readLatePreviewPages: async (tx: unknown, scope: unknown) => {
      const page = await readPreviewPage(tx, scope, { view: 'late' });
      return { expired: page, overdue: page };
    },
  } as unknown as MembershipDeadlinesService;
}

function deferred() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

describe('orderedDelivery', () => {
  it('writes sections in order and reports the first failure after settling', async () => {
    const written: object[] = [];
    const delivery = orderedDelivery(async (section) => {
      if ('fail' in section) throw new Error('socket closed');
      written.push(section);
    });
    delivery.push({ a: 1 });
    delivery.push({ fail: true });
    delivery.push({ b: 2 });
    await expect(delivery.done()).rejects.toThrow('socket closed');
    expect(written).toEqual([{ a: 1 }]);
  });
});

const WORKSPACE = {
  user: { id: 'user' },
  organization: { id: ORGANIZATION, name: 'Atlas', role: 'owner', status: 'active', sites: [], cashPinRequired: false, hasCashPin: true },
  organizationCount: 1,
  platformAdmin: false,
  announcementSummary: { total: 0, unread: 0, unreadNotifications: 0, importantAnnouncement: null },
  accessFingerprint: 'fingerprint',
} as const;

describe('DashboardOverviewService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('streams the selected workspace first and refuses before headers when it is withheld', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }) }),
    } as unknown as CredentialGateService;
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const financial = { readDashboardCashSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: object[] = [];
    const start = vi.fn();
    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, start, async (section) => {
      written.push(section);
    });
    expect(written[0]).toEqual({ workspace: WORKSPACE });
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);

    vi.mocked(scopeModule.resolveScopeWithWorkspace).mockResolvedValueOnce({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: null,
    });
    const refusedStart = vi.fn();
    const refused: object[] = [];
    await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, refusedStart, async (section) => {
      refused.push(section);
    })).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(refusedStart).not.toHaveBeenCalled();
    expect(refused).toEqual([]);
  });

  it('bounds each section statement by the controller deadline and attributes degraded sections by cause', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const metrics: string[] = [];
    const operations: string[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: (operation, work) => {
        operations.push(operation);
        return work(() => undefined);
      },
      recordRequestMetric: (name) => { metrics.push(name); },
    });
    const dialect = new PgDialect();
    const timeouts: unknown[] = [];
    const budgets: unknown[] = [];
    let savepoints = 0;
    const section = { execute: async (query: SQL) => { timeouts.push(statementTimeoutMs(dialect, query)); return []; } };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>, budget: unknown) => {
        budgets.push(budget);
        return work({ transaction: (inner: (tx: unknown) => Promise<unknown>) => { savepoints += 1; return inner(section); } });
      },
    } as unknown as CredentialGateService;
    const advance: Record<string, number> = { upcoming: 3_000, late: 3_250 };
    const failure: Record<string, Error | undefined> = {};
    const deadlines = deadlineReads(async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        clock += advance[filter.view] ?? 0;
        const error = failure[filter.view];
        if (error) throw error;
        return { items: [], hasMore: false };
      });
    const readDashboardCashSummary = vi.fn(async () => ({ total: 1 }));
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readDashboardCashSummary } as unknown as FinancialReadService);
    const read = async () => {
      const written: object[] = [];
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, clock + 8_000);
      return written;
    };
    try {
      const healthy = await read();
      expect(timeouts).toEqual(['2000', '750']);
      expect(operations.filter(operation => operation === 'dashboard_statement_timeout_setup')).toHaveLength(2);
      expect(budgets[0]).toMatchObject({ statementTimeoutMs: 5_000, deadline: 8_000, lane: 'heavy' });
      expect(healthy.at(-1)).toEqual({ summary: { total: 1 } });
      expect(metrics).toEqual([]);

      const databaseError = (message: string) => Object.assign(new Error('Failed query'), {
        cause: Object.assign(new Error(message), { code: '57014' }),
      });
      failure.upcoming = databaseError('canceling statement due to statement timeout');
      failure.expired = databaseError('canceling statement due to user request');
      advance.expired = 5_000;
      savepoints = 0;
      const degraded = await read();
      expect(degraded).toEqual([{ workspace: WORKSPACE }, { upcoming: null }, { expired: null }, { overdue: null }, { summary: null }]);
      expect(savepoints).toBe(2);
      expect(readDashboardCashSummary).toHaveBeenCalledOnce();
      expect(metrics).toEqual(['dashboard_section_timeouts', 'dashboard_section_failures', 'dashboard_sections_skipped', 'dashboard_sections_skipped']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });
  function sectionHarness(clock: { now: number }) {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    const metrics: string[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: (_operation, work) => work(() => undefined),
      recordRequestMetric: (name) => { metrics.push(name); },
    });
    const dialect = new PgDialect();
    const statements: string[] = [];
    const onExecute: { hook?: () => void } = {};
    const section = { execute: async (query: SQL) => { statements.push(`timeout ${statementTimeoutMs(dialect, query)}`); onExecute.hook?.(); return []; } };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ ...section, transaction: (inner: (tx: unknown) => Promise<unknown>) => inner(section) }),
    } as unknown as CredentialGateService;
    return { metrics, statements, onExecute, gate };
  }

  type CashSectionEvent = {
    kind: 'timeout' | 'bind' | 'projection' | 'legacy' | 'other';
    sql: string;
    timeoutMs?: string;
    params: unknown[];
  };

  function cashProjectionRow(overrides: Record<string, unknown> = {}) {
    return {
      allReady: true,
      siteId: '00000000-0000-4000-8000-000000000011',
      siteName: 'Atlas One',
      authUserId: '00000000-0000-4000-8000-000000000012',
      email: 'collector@atlas.test',
      todayCount: '2',
      todayNet: '500',
      todayReversedCount: '1',
      todayReversedAmount: '100',
      weekCount: '3',
      weekNet: '700',
      weekReversedCount: '1',
      weekReversedAmount: '100',
      monthCount: '4',
      monthNet: '900',
      monthReversedCount: '1',
      monthReversedAmount: '100',
      ...overrides,
    };
  }

  function legacyCashGrain(overrides: Record<string, unknown> = {}) {
    const { allReady: _allReady, ...grain } = cashProjectionRow(overrides);
    return grain;
  }

  function cashProjectionHarness(clock: { now: number }) {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
    const metrics: string[] = [];
    const operations: string[] = [];
    setActiveTelemetryRuntime({
      reportUnexpectedError: () => undefined,
      traceDatabaseOperation: (operation, work) => {
        operations.push(operation);
        return work(() => undefined);
      },
      recordRequestMetric: (name) => { metrics.push(name); },
    });
    const dialect = new PgDialect();
    const events: CashSectionEvent[] = [];
    const state: {
      projection: unknown[];
      legacy: unknown[];
      onProjection?: () => void;
      completedTransactions: number;
      failedTransactions: number;
    } = {
      projection: [],
      legacy: [],
      completedTransactions: 0,
      failedTransactions: 0,
    };
    const execute = async (query: SQL) => {
      const parsed = dialect.sqlToQuery(query);
      let kind: CashSectionEvent['kind'] = 'other';
      let timeoutMs: string | undefined;
      const timeout = /^SET LOCAL statement_timeout = '(\d+)ms'$/.exec(parsed.sql);
      if (timeout?.[1] !== undefined) {
        kind = 'timeout';
        timeoutMs = timeout[1];
      } else if (/set_config\('gymtrack\.staff_admin_organization_id'/.test(parsed.sql)) {
        kind = 'bind';
      } else if (/app\.dashboard_cash_collectors/.test(parsed.sql)) {
        kind = 'projection';
      } else if (/collector_groups/.test(parsed.sql)) {
        kind = 'legacy';
      }
      events.push({
        kind,
        sql: parsed.sql,
        ...(timeoutMs === undefined ? {} : { timeoutMs }),
        params: parsed.params,
      });
      if (kind === 'projection') {
        state.onProjection?.();
        return state.projection;
      }
      if (kind === 'legacy') return state.legacy;
      return [];
    };
    const transaction = async (
      inner: (section: { execute: typeof execute }) => Promise<unknown>,
    ) => {
      try {
        const result = await inner({ execute });
        state.completedTransactions += 1;
        return result;
      } catch (error) {
        state.failedTransactions += 1;
        throw error;
      }
    };
    const tx = { execute, transaction };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (inner: unknown) => Promise<unknown>) =>
        work(tx),
    } as unknown as CredentialGateService;
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const financial = new FinancialReadService(
      {} as DatabaseService,
      RbacRolloutState.disabled(),
    );
    const service = new DashboardOverviewService(
      gate,
      RbacRolloutState.disabled(),
      deadlines,
      financial,
    );
    return { service, events, metrics, operations, state };
  }

  async function readWith(service: DashboardOverviewService, clock: { now: number }, controller: AbortController) {
    const written: object[] = [];
    const start = vi.fn();
    await service.read(
      { id: 'user' },
      ORGANIZATION,
      '/dashboard-overview',
      controller.signal,
      start,
      async (section) => { written.push(section); },
      clock.now + 8_000,
    );
    return { written, start };
  }

  it('degrades cash without running legacy SQL when projection reaches the cleanup reserve, then recovers', async () => {
    const clock = { now: 1_000 };
    const { service, events, metrics, state } = cashProjectionHarness(clock);
    try {
      state.projection = [cashProjectionRow({ allReady: false })];
      state.onProjection = () => { clock.now = 8_000; };
      const { written } = await readWith(service, clock, new AbortController());
      expect(written.map((section) => Object.keys(section)[0])).toEqual(
        ['workspace', 'upcoming', 'expired', 'overdue', 'summary'],
      );
      expect(written.at(-1)).toEqual({ summary: null });
      expect(events.some((event) => event.kind === 'legacy')).toBe(false);
      expect(events.filter((event) => event.kind === 'timeout').map((event) => event.timeoutMs))
        .not.toContain('1200');
      expect(metrics).toEqual(['dashboard_sections_skipped']);
      expect(state.completedTransactions).toBe(1);
      expect(state.failedTransactions).toBe(1);

      clock.now = 1_000;
      state.projection = [cashProjectionRow()];
      state.onProjection = undefined;
      state.legacy = [];
      metrics.length = 0;
      events.length = 0;
      const recovered = await readWith(service, clock, new AbortController());
      expect(recovered.written.map((section) => Object.keys(section)[0])).toEqual(
        ['workspace', 'upcoming', 'expired', 'overdue', 'summary'],
      );
      expect(recovered.written.at(-1)).toEqual({
        summary: expect.objectContaining({
          currency: 'MAD',
          today: { count: 2, netAmountMinor: '500', reversedCount: 1, reversedAmountMinor: '100' },
        }),
      });
      expect(events.some((event) => event.kind === 'legacy')).toBe(false);
      expect(metrics).toEqual([]);
      expect(state.completedTransactions).toBe(3);
      expect(state.failedTransactions).toBe(1);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('lowers the statement timeout before legacy SQL when positive remaining budget is smaller', async () => {
    const clock = { now: 1_000 };
    const { service, events, metrics, state } = cashProjectionHarness(clock);
    try {
      state.projection = [cashProjectionRow({ allReady: false })];
      state.legacy = [legacyCashGrain()];
      state.onProjection = () => { clock.now = 6_800; };
      const { written } = await readWith(service, clock, new AbortController());
      expect(written.at(-1)).toEqual({
        summary: expect.objectContaining({
          currency: 'MAD',
          today: { count: 2, netAmountMinor: '500', reversedCount: 1, reversedAmountMinor: '100' },
        }),
      });
      const legacyIndex = events.findIndex((event) => event.kind === 'legacy');
      expect(legacyIndex).toBeGreaterThan(0);
      expect(events[legacyIndex - 1]).toMatchObject({ kind: 'timeout', timeoutMs: '1200' });
      expect(events.filter((event) => event.kind === 'legacy')).toHaveLength(1);
      expect(metrics).toEqual([]);
      expect(state.completedTransactions).toBe(2);
      expect(state.failedTransactions).toBe(0);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('follows the cancellation path when projection aborts the fallback rearm, then recovers', async () => {
    const clock = { now: 1_000 };
    const { service, events, metrics, state } = cashProjectionHarness(clock);
    try {
      const controller = new AbortController();
      const reason = new DOMException('Dashboard budget cancelled', 'AbortError');
      state.projection = [cashProjectionRow({ allReady: false })];
      state.legacy = [legacyCashGrain()];
      state.onProjection = () => { controller.abort(reason); };
      const written: object[] = [];
      await expect(service.read(
        { id: 'user' },
        ORGANIZATION,
        '/dashboard-overview',
        controller.signal,
        () => undefined,
        async (section) => { written.push(section); },
        9_000,
      )).rejects.toBe(reason);
      expect(written.map((section) => Object.keys(section)[0])).toEqual(
        ['workspace', 'upcoming', 'expired', 'overdue'],
      );
      expect(events.some((event) => event.kind === 'legacy')).toBe(false);
      expect(metrics).toEqual(['dashboard_sections_cancelled']);
      expect(state.completedTransactions).toBe(1);
      expect(state.failedTransactions).toBe(1);

      clock.now = 1_000;
      state.projection = [cashProjectionRow()];
      state.onProjection = undefined;
      state.legacy = [];
      metrics.length = 0;
      events.length = 0;
      const recovered = await readWith(service, clock, new AbortController());
      expect(recovered.written.at(-1)).toEqual({
        summary: expect.objectContaining({ currency: 'MAD' }),
      });
      expect(events.some((event) => event.kind === 'legacy')).toBe(false);
      expect(metrics).toEqual([]);
      expect(state.completedTransactions).toBe(3);
      expect(state.failedTransactions).toBe(1);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('keeps the delivered upcoming list and rebinds the next section if the shared deadline savepoint rejects after its callback', async () => {
    const { metrics, statements } = sectionHarness({ now: 1_000 });
    const dialect = new PgDialect();
    let effective = '5000';
    let savepoints = 0;
    const observed: string[] = [];
    const section = {
      execute: async (query: SQL) => {
        effective = statementTimeoutMs(dialect, query);
        statements.push(`timeout ${effective}`);
        return [];
      },
    };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({
          transaction: async (inner: (tx: unknown) => Promise<unknown>) => {
            const inherited = effective;
            const result = await inner(section);
            if (++savepoints === 1) {
              effective = inherited;
              throw new Error('Savepoint rolled back');
            }
            return result;
          },
        }),
    } as unknown as CredentialGateService;
    const readPreviewPage = async () => {
      observed.push(effective);
      return { items: [], hasMore: false };
    };
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, _rearm: unknown, sectionTimeoutMs?: number) => {
      observed.push(sectionTimeoutMs === undefined ? effective : `bound with ${sectionTimeoutMs}`);
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlineReads(readPreviewPage), { readDashboardCashSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(observed).toEqual(['2000', '2000', '2000', '1000', 'bound with 5000']);
      expect(statements).toEqual(['timeout 2000', 'timeout 2000', 'timeout 1000']);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { overdue: { items: [], hasMore: false } }, { summary: { total: 1 } }]);
      expect(metrics).toEqual(['dashboard_section_failures']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { failing: [], events: ['savepoint', 'upcoming', 'late', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: { view: 'late' } }, { overdue: { view: 'late' } }] },
    { failing: ['late'], events: ['savepoint', 'upcoming', 'late', 'savepoint', 'expired', 'savepoint', 'overdue', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: { view: 'expired' } }, { overdue: { view: 'overdue' } }] },
    { failing: ['late', 'overdue'], events: ['savepoint', 'upcoming', 'late', 'savepoint', 'expired', 'savepoint', 'overdue', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: { view: 'expired' } }, { overdue: null }] },
    { failing: ['late', 'expired'], events: ['savepoint', 'upcoming', 'late', 'savepoint', 'expired', 'savepoint', 'overdue', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: null }, { overdue: { view: 'overdue' } }] },
    { failing: ['upcoming'], events: ['savepoint', 'upcoming', 'savepoint', 'expired', 'savepoint', 'overdue', 'savepoint'], written: [{ upcoming: null }, { expired: { view: 'expired' } }, { overdue: { view: 'overdue' } }] },
  ])('reads the deadline lists in one savepoint and recovers each list alone when $failing fail', async ({ failing, events: expectedEvents, written: expectedWritten }) => {
    const { metrics } = sectionHarness({ now: 1_000 });
    const events: string[] = [];
    const written: object[] = [];
    const section = { execute: async () => [] };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (tx: unknown) => Promise<unknown>) => { events.push('savepoint'); return inner(section); } }),
    } as unknown as CredentialGateService;
    const readPreviewPage = async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
      events.push(filter.view);
      if (filter.view === 'late') {
        await vi.waitFor(() => expect(written).toContainEqual({ upcoming: { view: 'upcoming' } }));
      }
      if (failing.includes(filter.view)) throw new Error('division by zero');
      return { view: filter.view };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlineReads(readPreviewPage), { readDashboardCashSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService);
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(events).toEqual(expectedEvents);
      expect(written).toEqual([{ workspace: WORKSPACE }, ...expectedWritten, { summary: { total: 1 } }]);
      expect(metrics).toEqual(failing.map(() => 'dashboard_section_failures'));
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { binding: 'leaves the full ceiling', bindingMs: 100, statements: ['timeout 2000', 'bind with timeout 5000', 'rows'], summary: { total: 1 } },
    { binding: 'consumes most of the budget', bindingMs: 6_000, statements: ['timeout 2000', 'bind with timeout 5000', 'timeout 1000', 'rows'], summary: { total: 1 } },
    { binding: 'exhausts the budget', bindingMs: 7_000, statements: ['timeout 2000', 'bind with timeout 5000'], summary: null },
  ])('re-arms the cash-summary statement timeout when Owner binding $binding', async ({ bindingMs, statements: expected, summary }) => {
    const clock = { now: 1_000 };
    const { metrics, statements, gate } = sectionHarness(clock);
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>, sectionTimeoutMs?: number) => {
      statements.push(`bind with timeout ${sectionTimeoutMs}`);
      clock.now += bindingMs;
      await beforeRows();
      statements.push('rows');
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readDashboardCashSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, clock.now + 8_000);
      expect(statements).toEqual(expected);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { overdue: { items: [], hasMore: false } }, { summary }]);
      expect(metrics).toEqual(summary ? [] : ['dashboard_sections_skipped']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    {
      name: 'a client disconnect followed by a database statement timeout',
      reason: new DOMException('Client closed', 'AbortError'),
      error: Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }) }),
      metric: 'dashboard_section_timeouts',
    },
    {
      name: 'the request deadline followed by a late database failure',
      reason: new DOMException('Dashboard deadline', 'TimeoutError'),
      error: Object.assign(new Error('Failed query'), { cause: Object.assign(new Error('division by zero'), { code: '22012' }) }),
      metric: 'dashboard_section_failures',
    },
    { name: 'an explicit cancellation without a database timeout', reason: new DOMException('Client closed', 'AbortError'), error: undefined, metric: 'dashboard_sections_cancelled' },
  ])('records $name before propagating the cancellation', async ({ reason, error, metric }) => {
    const { metrics, gate } = sectionHarness({ now: 1_000 });
    const controller = new AbortController();
    const deadlines = deadlineReads(async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        if (filter.view === 'upcoming') return { items: [], hasMore: false };
        controller.abort(reason);
        throw error ?? controller.signal.reason;
      });
    const readDashboardCashSummary = vi.fn();
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readDashboardCashSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', controller.signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000)).rejects.toBe(reason);
      expect(metrics).toEqual([metric]);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }]);
      expect(readDashboardCashSummary).not.toHaveBeenCalled();
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { left: 'less than the identity ceiling', budgetMs: 5_500, statements: ['timeout 4500', 'scope'] },
    { left: 'nothing', budgetMs: 1_000, statements: [] },
  ])('re-arms or refuses before scope resolution when the request has $left left', async ({ budgetMs, statements: expected }) => {
    const clock = { now: 1_000 };
    const { statements, gate } = sectionHarness(clock);
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockImplementation(async () => {
      statements.push('scope');
      return {
        scope: { organizationId: ORGANIZATION, role: 'custom', siteIds: [], organizationStatus: 'active', permissions: new Set() },
        workspace: WORKSPACE as never,
      };
    });
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), {} as MembershipDeadlinesService, {} as FinancialReadService);
    try {
      const read = service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async () => undefined, clock.now + budgetMs);
      if (expected.length === 0) await expect(read).rejects.toMatchObject({ code: 'ETIMEDOUT' });
      else await read;
      expect(statements).toEqual(expected);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { during: 'the first section timeout', statement: 'timeout 2000', spendMs: 7_000, bindingMs: 0, budgetMs: 8_000, statements: ['timeout 2000'], written: [{ upcoming: null }, { expired: null }, { overdue: null }, { summary: null }], metrics: ['dashboard_sections_skipped', 'dashboard_sections_skipped', 'dashboard_sections_skipped', 'dashboard_sections_skipped'] },
    { during: 'the re-arm after Owner binding', statement: 'timeout 50', spendMs: 100, bindingMs: 6_950, budgetMs: 8_000, statements: ['timeout 2000', 'bind with timeout 5000', 'timeout 50'], written: [{ upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { overdue: { items: [], hasMore: false } }, { summary: null }], metrics: ['dashboard_sections_skipped'] },
    { during: 'the re-arm before scope resolution', statement: 'timeout 4500', spendMs: 4_500, bindingMs: 0, budgetMs: 5_500, statements: ['timeout 4500'], written: [], metrics: [] },
  ])('starts no further SQL when the budget runs out during $during', async ({ statement, spendMs, bindingMs, budgetMs, statements: expected, written: expectedWritten, metrics: expectedMetrics }) => {
    const clock = { now: 1_000 };
    const { metrics, statements, onExecute, gate } = sectionHarness(clock);
    onExecute.hook = () => {
      if (statements.at(-1) === statement) clock.now += spendMs;
    };
    const readPreviewPage = vi.fn(async () => {
      statements.push('page');
      return { items: [], hasMore: false };
    });
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>, sectionTimeoutMs?: number) => {
      statements.push(`bind with timeout ${sectionTimeoutMs}`);
      clock.now += bindingMs;
      await beforeRows();
      statements.push('rows');
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlineReads(readPreviewPage), { readDashboardCashSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      const read = service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, clock.now + budgetMs);
      if (expectedWritten.length === 0) await expect(read).rejects.toMatchObject({ code: 'ETIMEDOUT' });
      else await read;
      expect(statements.filter((entry) => entry !== 'page')).toEqual(expected);
      expect(written).toEqual(expectedWritten.length ? [{ workspace: WORKSPACE }, ...expectedWritten] : []);
      expect(metrics).toEqual(expectedMetrics);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { role: 'owner', set: true, remaining: 'enough', clockMs: 0, statements: ['upcoming', 'late', 'cash with timeout 5000'] },
    { role: 'owner', set: false, remaining: 'enough', clockMs: 0, statements: ['timeout 2000', 'upcoming', 'late', 'cash with timeout 5000'] },
    { role: 'owner', set: true, remaining: 'less than the deadline limit', clockMs: 5_500, statements: ['timeout 1500', 'upcoming', 'late', 'cash with timeout undefined'] },
    { role: 'custom', set: false, remaining: 'enough', clockMs: 0, statements: ['timeout 2000', 'upcoming', 'expired', 'timeout 5000', 'cash with timeout undefined'] },
  ] as const)('limits every section of a $role with $remaining time when the workspace read set the deadline limit: $set', async ({ role, set, clockMs, statements: expected }) => {
    const clock = { now: 1_000 };
    const { statements, gate } = sectionHarness(clock);
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockImplementation(async (...args) => {
      expect(args[4]).toBe(2_000);
      clock.now += clockMs;
      return {
        scope: {
          organizationId: ORGANIZATION, role, siteIds: [], organizationStatus: 'active',
          permissions: new Set(['members.read', 'memberships.read', 'payments.summary.read'] as const),
        },
        workspace: WORKSPACE as never,
        sectionTimeoutSet: set,
      };
    });
    const readPreviewPage = async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
      statements.push(filter.view);
      return { items: [], hasMore: false };
    };
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, _rearm: unknown, sectionTimeoutMs?: number) => {
      statements.push(`cash with timeout ${sectionTimeoutMs}`);
      return { total: 1 };
    };
    const rollout = new RbacRolloutState(['members.read', 'memberships.read', 'payments.summary.read']);
    const service = new DashboardOverviewService(gate, rollout, deadlineReads(readPreviewPage), { readDashboardCashSummary } as unknown as FinancialReadService);
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async () => undefined, clock.now + 8_000);
      expect(statements).toEqual(expected);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { granted: ['members.read', 'memberships.read', 'periods.read'], reads: ['upcoming', 'late'], sections: ['workspace', 'upcoming', 'expired', 'overdue'] },
    { granted: ['members.read', 'memberships.read'], reads: ['upcoming', 'expired'], sections: ['workspace', 'upcoming', 'expired'] },
    { granted: ['members.read', 'periods.read'], reads: [], sections: ['workspace'] },
    { granted: ['memberships.read', 'periods.read'], reads: [], sections: ['workspace'] },
    { granted: ['periods.read'], reads: [], sections: ['workspace'] },
  ] as const)('reads and sends unpaid periods only to a role that may see them: $granted', async ({ granted, reads: expectedReads, sections }) => {
    const { gate } = sectionHarness({ now: 1_000 });
    vi.mocked(scopeModule.resolveScopeWithWorkspace).mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'custom', siteIds: [], organizationStatus: 'active', permissions: new Set(granted) },
      workspace: WORKSPACE as never,
    });
    const reads: string[] = [];
    const deadlines = deadlineReads(async (_tx, _scope, filter) => {
      reads.push(filter.view);
      return { items: [], hasMore: false };
    });
    const rollout = new RbacRolloutState(['members.read', 'memberships.read', 'periods.read']);
    const service = new DashboardOverviewService(gate, rollout, deadlines, {} as FinancialReadService);
    const written: object[] = [];
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(reads).toEqual(expectedReads);
      expect(written.map((part) => Object.keys(part)[0])).toEqual(sections);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('starts no cash-summary rows when the request is cancelled while the timeout is re-armed', async () => {
    const clock = { now: 1_000 };
    const { metrics, statements, onExecute, gate } = sectionHarness(clock);
    const controller = new AbortController();
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>, sectionTimeoutMs?: number) => {
      statements.push(`bind with timeout ${sectionTimeoutMs}`);
      clock.now += 3_000;
      onExecute.hook = () => controller.abort(new DOMException('Client closed', 'AbortError'));
      await beforeRows();
      statements.push('rows');
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readDashboardCashSummary } as unknown as FinancialReadService);
    try {
      await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', controller.signal, () => undefined, async () => undefined, 9_000))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(statements).toEqual(['timeout 2000', 'bind with timeout 5000', 'timeout 4000']);
      expect(metrics).toEqual(['dashboard_sections_cancelled']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('commits the transaction without waiting for a slow reader and keeps section order', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const events: string[] = [];
    const tx = { transaction: (work: (section: unknown) => Promise<unknown>) => work({ execute: async () => [] }) };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) => {
        const result = await work(tx);
        events.push('transaction-finished');
        return result;
      },
    } as unknown as CredentialGateService;
    const deadlines = deadlineReads(async (_tx: unknown, _scope: unknown, filter: { view: string }) => ({ items: [], hasMore: false, view: filter.view }));
    const financial = { readDashboardCashSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);

    const slowReader = deferred();
    const written: string[] = [];
    const reading = service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
      const key = Object.keys(section)[0]!;
      if (key === 'upcoming') await slowReader.promise;
      written.push(key);
    });

    await vi.waitFor(() => expect(events).toContain('transaction-finished'));
    expect(written).toEqual(['workspace']);
    slowReader.resolve();
    await reading;
    expect(written).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
  });
  it('delegates the cash projection and delivers its legacy fallback unchanged without calling readSummary', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }) }),
    } as unknown as CredentialGateService;
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const fallback = { currency: 'MAD', today: { count: 2, netAmountMinor: '500' }, fallback: true };
    const readDashboardCashSummary = vi.fn(async (_tx: unknown, _scope: unknown, rearm?: () => Promise<void>) => {
      await rearm?.();
      return fallback;
    });
    const readSummary = vi.fn();
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, {
      readDashboardCashSummary,
      readSummary,
    } as unknown as FinancialReadService);
    const written: object[] = [];

    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
      written.push(section);
    });

    expect(readDashboardCashSummary).toHaveBeenCalledOnce();
    expect(readDashboardCashSummary).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ organizationId: ORGANIZATION, role: 'owner' }),
      expect.any(Function),
      5_000,
    );
    expect(readSummary).not.toHaveBeenCalled();
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
    expect(written.at(-1)).toEqual({ summary: fallback });
  });

  it('never reads or streams the cash summary for a legacy Manager', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'manager', siteIds: ['00000000-0000-4000-8000-000000000002'], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }) }),
    } as unknown as CredentialGateService;
    const deadlines = deadlineReads(async () => ({ items: [], hasMore: false }));
    const readDashboardCashSummary = vi.fn(async () => ({ total: 1 }));
    const financial = { readDashboardCashSummary } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: string[] = [];

    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
      written.push(Object.keys(section)[0]!);
    });

    expect(written).toEqual(['workspace', 'upcoming', 'expired', 'overdue']);
    expect(readDashboardCashSummary).not.toHaveBeenCalled();
  });
});

const SINGLE = { id: ORGANIZATION, status: 'active', role: 'owner' };

describe('dashboardEntryDecision', () => {
  it.each([
    ['a platform admin with gym access keeps the workspace choice', { platformAdmin: true, organizationCount: 1, first: SINGLE }, { route: 'start' }],
    ['a platform admin without gyms opens administration', { platformAdmin: true, organizationCount: 0, first: null }, { route: 'admin' }],
    ['an account without memberships has no access', { platformAdmin: false, organizationCount: 0, first: null }, { route: 'no-access' }],
    ['several memberships go to the chooser', { platformAdmin: false, organizationCount: 2, first: SINGLE }, { route: 'choose' }],
    ['a provisioning owner returns to the entry decision', { platformAdmin: false, organizationCount: 1, first: { ...SINGLE, status: 'provisioning' } }, { route: 'start' }],
    ['a single active owner opens the workspace', { platformAdmin: false, organizationCount: 1, first: SINGLE }, { organizationId: ORGANIZATION }],
    ['a single suspended manager opens the workspace', { platformAdmin: false, organizationCount: 1, first: { ...SINGLE, role: 'manager', status: 'suspended' } }, { organizationId: ORGANIZATION }],
    ['a count without a membership row fails closed', { platformAdmin: false, organizationCount: 1, first: null }, { route: 'no-access' }],
  ])('%s', (_name, row, expected) => {
    expect(dashboardEntryDecision(row)).toEqual(expected);
  });
});

describe('DashboardOverviewService login entry', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function entryService(entryRow: unknown, execute?: () => Promise<unknown[]>) {
    const statements: string[] = [];
    const queries: unknown[] = [];
    const entryRecord = entryRow && typeof entryRow === 'object' ? entryRow as Record<string, unknown> : undefined;
    const projection = entryRecord && 'organizationCount' in entryRecord && !('memberships' in entryRecord)
      ? {
          platformAdmin: entryRecord['platformAdmin'],
          memberships: {
            organizationCount: entryRecord['organizationCount'],
            first: entryRecord['first'],
          },
        }
      : entryRow;
    const tx = {
      execute: async (query?: unknown) => {
        statements.push('dashboard_entry');
        if (query !== undefined) queries.push(query);
        return execute ? execute() : [projection];
      },
      transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }),
    };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (inner: unknown) => Promise<unknown>) => work(tx),
    } as unknown as CredentialGateService;
    const readPreviewPage = vi.fn(async () => ({ items: [], hasMore: false }));
    const readDashboardCashSummary = vi.fn(async () => ({ total: 1 }));
    const service = new DashboardOverviewService(
      gate, RbacRolloutState.disabled(),
      deadlineReads(readPreviewPage),
      { readDashboardCashSummary } as unknown as FinancialReadService,
    );
    return { service, statements, queries, readPreviewPage, readDashboardCashSummary };
  }

  async function read(service: DashboardOverviewService, organization: unknown, url: string) {
    const written: object[] = [];
    const start = vi.fn();
    await service.read({ id: 'user' }, organization, url, new AbortController().signal, start, async (section) => {
      written.push(section);
    });
    return { written, start };
  }

  it('selects the only workspace without a header and streams it before the permitted sections', async () => {
    const resolveScope = vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const { service, statements } = entryService({ platformAdmin: false, organizationCount: 1, first: SINGLE });

    const { written, start } = await read(service, undefined, '/dashboard-overview?entry=login');

    expect(statements).toEqual(['dashboard_entry']);
    expect(resolveScope).toHaveBeenCalledOnce();
    expect(resolveScope).toHaveBeenCalledWith(expect.anything(), { id: 'user' }, ORGANIZATION, expect.anything(), 2_000);
    expect(start).toHaveBeenCalledTimes(1);
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'overdue', 'summary']);
  });

  it.each([
    ['several memberships', { platformAdmin: false, organizationCount: 2, first: SINGLE }, 'choose'],
    ['a platform admin with gyms', { platformAdmin: true, organizationCount: 1, first: SINGLE }, 'start'],
    ['a platform admin without gyms', { platformAdmin: true, organizationCount: 0, first: null }, 'admin'],
    ['no membership', { platformAdmin: false, organizationCount: 0, first: null }, 'no-access'],
    ['a provisioning owner', { platformAdmin: false, organizationCount: 1, first: { ...SINGLE, status: 'provisioning' } }, 'start'],
  ])('answers %s with one routing record and no widget work', async (_name, row, route) => {
    const resolveScope = vi.spyOn(scopeModule, 'resolveScopeWithWorkspace');
    const { service, readPreviewPage, readDashboardCashSummary } = entryService(row);

    const { written, start } = await read(service, undefined, '/dashboard-overview?entry=login');

    expect(written).toEqual([{ route }]);
    expect(start).toHaveBeenCalledTimes(1);
    expect(resolveScope).not.toHaveBeenCalled();
    expect(readPreviewPage).not.toHaveBeenCalled();
    expect(readDashboardCashSummary).not.toHaveBeenCalled();
  });

  it.each([
    ['a missing header without the entry mode', undefined, '/dashboard-overview'],
    ['an unknown entry mode', undefined, '/dashboard-overview?entry=sidebar'],
    ['an empty entry mode', undefined, '/dashboard-overview?entry='],
    ['a repeated entry mode', undefined, '/dashboard-overview?entry=login&entry=login'],
    ['an entry mode with an organization header', ORGANIZATION, '/dashboard-overview?entry=login'],
    ['an entry mode with an empty organization header', '', '/dashboard-overview?entry=login'],
    ['an unrecognized query parameter', undefined, '/dashboard-overview?entry=login&organization=x'],
    ['a malformed organization header', 'not-a-uuid', '/dashboard-overview'],
  ])('rejects %s before any database work', async (_name, organization, url) => {
    const resolveScope = vi.spyOn(scopeModule, 'resolveScopeWithWorkspace');
    const { service, statements } = entryService({ platformAdmin: false, organizationCount: 1, first: SINGLE });

    const written: object[] = [];
    const start = vi.fn();
    await expect(service.read({ id: 'user' }, organization, url, new AbortController().signal, start, async (section) => {
      written.push(section);
    })).rejects.toMatchObject({ response: { code: 'VALIDATION_ERROR' } });
    expect(statements).toEqual([]);
    expect(resolveScope).not.toHaveBeenCalled();
    expect(start).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it('refuses a selected organization whose live scope is denied without starting the stream', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockRejectedValue(new (class extends Error {
      response = { code: 'FORBIDDEN' };
    })('denied'));
    const { service } = entryService({ platformAdmin: false, organizationCount: 1, first: SINGLE });

    const written: object[] = [];
    const start = vi.fn();
    await expect(service.read({ id: 'user' }, undefined, '/dashboard-overview?entry=login', new AbortController().signal, start, async (section) => {
      written.push(section);
    })).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(start).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it('fails before headers when the entry statement times out', async () => {
    const timeout = new Error('Failed query', {
      cause: Object.assign(new Error('canceling statement due to statement timeout'), { code: '57014' }),
    });
    const resolveScope = vi.spyOn(scopeModule, 'resolveScopeWithWorkspace');
    const { service, statements, readPreviewPage, readDashboardCashSummary } = entryService(null, async () => { throw timeout; });

    const written: object[] = [];
    const start = vi.fn();
    await expect(service.read({ id: 'user' }, undefined, '/dashboard-overview?entry=login', new AbortController().signal, start, async (section) => {
      written.push(section);
    })).rejects.toBe(timeout);
    expect(statements).toEqual(['dashboard_entry']);
    expect(start).not.toHaveBeenCalled();
    expect(written).toEqual([]);
    expect(resolveScope).not.toHaveBeenCalled();
    expect(readPreviewPage).not.toHaveBeenCalled();
    expect(readDashboardCashSummary).not.toHaveBeenCalled();
  });

  it('writes no route when the client disconnects during the entry statement', async () => {
    const controller = new AbortController();
    const { service } = entryService(null, async () => {
      controller.abort(new Error('client closed'));
      return [{ platformAdmin: false, memberships: { organizationCount: 2, first: SINGLE } }];
    });

    const written: object[] = [];
    const start = vi.fn();
    await expect(service.read({ id: 'user' }, undefined, '/dashboard-overview?entry=login', controller.signal, start, async (section) => {
      written.push(section);
    })).rejects.toThrow('client closed');
    expect(start).not.toHaveBeenCalled();
    expect(written).toEqual([]);
  });

  it('derives the visible membership count and first organization from one membership relation', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const { service, queries } = entryService({ platformAdmin: false, organizationCount: 1, first: SINGLE });

    await read(service, undefined, '/dashboard-overview?entry=login');

    expect(queries).toHaveLength(1);
    const query = new PgDialect().sqlToQuery(queries[0] as SQL);
    expect(query.sql.match(/FROM app\.staff_memberships/g)).toHaveLength(1);
    expect(query.sql.match(/JOIN app\.organizations/g)).toHaveLength(1);
    expect(query.sql).toContain("'organizationCount', count(*)::int");
    expect(query.sql).toContain("array_agg(jsonb_build_object('id', o.id, 'status', o.status, 'role', m.role) ORDER BY o.id)");
  });

  it('keeps an explicit organization header on the existing path without the entry projection', async () => {
    vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
      scope: { organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set() },
      workspace: WORKSPACE as never,
    });
    const { service, statements } = entryService({ platformAdmin: true, organizationCount: 3, first: SINGLE });

    const { written } = await read(service, ORGANIZATION, '/dashboard-overview');

    expect(statements).toEqual([]);
    expect(written[0]).toEqual({ workspace: WORKSPACE });
  });
});
