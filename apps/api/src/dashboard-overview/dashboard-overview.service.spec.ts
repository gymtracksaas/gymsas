import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { CredentialGateReadException } from '../auth/credential-gate.service.js';
import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import { CustomerDomainError } from '../customer-domain/errors/customer-domain.error.js';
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
  announcementSummary: { total: 0, importantAnnouncement: null },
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
    const deadlines = { readPreviewPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const financial = { readDashboardCashSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: object[] = [];
    const start = vi.fn();
    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, start, async (section) => {
      written.push(section);
    });
    expect(written[0]).toEqual({ workspace: WORKSPACE });
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'summary']);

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
    const advance: Record<string, number> = { upcoming: 3_000, expired: 3_250 };
    const failure: Record<string, Error | undefined> = {};
    const deadlines = {
      readPreviewPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        clock += advance[filter.view] ?? 0;
        const error = failure[filter.view];
        if (error) throw error;
        return { items: [], hasMore: false };
      },
    } as unknown as MembershipDeadlinesService;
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
      expect(degraded).toEqual([{ workspace: WORKSPACE }, { upcoming: null }, { expired: null }, { summary: null }]);
      expect(savepoints).toBe(2);
      expect(readDashboardCashSummary).toHaveBeenCalledOnce();
      expect(metrics).toEqual(['dashboard_section_timeouts', 'dashboard_section_failures', 'dashboard_sections_skipped']);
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
    const deadlines = {
      readPreviewPage: async () => ({ items: [], hasMore: false }),
    } as unknown as MembershipDeadlinesService;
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
        ['workspace', 'upcoming', 'expired', 'summary'],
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
        ['workspace', 'upcoming', 'expired', 'summary'],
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
        ['workspace', 'upcoming', 'expired'],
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
    const readDashboardCashSummary = async () => {
      observed.push(effective);
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), { readPreviewPage } as unknown as MembershipDeadlinesService, { readDashboardCashSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(observed).toEqual(['2000', '2000', '5000']);
      expect(statements).toEqual(['timeout 2000', 'timeout 5000']);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }, { expired: null }, { summary: { total: 1 } }]);
      expect(metrics).toEqual(['dashboard_section_failures']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { failing: undefined, events: ['savepoint', 'upcoming', 'expired', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: { view: 'expired' } }], metrics: [] },
    { failing: 'expired', events: ['savepoint', 'upcoming', 'expired', 'savepoint'], written: [{ upcoming: { view: 'upcoming' } }, { expired: null }], metrics: ['dashboard_section_failures'] },
    { failing: 'upcoming', events: ['savepoint', 'upcoming', 'savepoint', 'expired', 'savepoint'], written: [{ upcoming: null }, { expired: { view: 'expired' } }], metrics: ['dashboard_section_failures'] },
  ])('reads both deadline lists in one savepoint and recovers independently when $failing fails', async ({ failing, events: expectedEvents, written: expectedWritten, metrics: expectedMetrics }) => {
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
      if (filter.view === 'expired' && failing !== 'upcoming') {
        await vi.waitFor(() => expect(written).toContainEqual({ upcoming: { view: 'upcoming' } }));
      }
      if (filter.view === failing) throw new Error('division by zero');
      return { view: filter.view };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), { readPreviewPage } as unknown as MembershipDeadlinesService, { readDashboardCashSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService);
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(events).toEqual(expectedEvents);
      expect(written).toEqual([{ workspace: WORKSPACE }, ...expectedWritten, { summary: { total: 1 } }]);
      expect(metrics).toEqual(expectedMetrics);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });

  it.each([
    { binding: 'leaves the full ceiling', bindingMs: 100, statements: ['timeout 2000', 'timeout 5000', 'bind', 'rows'], summary: { total: 1 } },
    { binding: 'consumes most of the budget', bindingMs: 6_000, statements: ['timeout 2000', 'timeout 5000', 'bind', 'timeout 1000', 'rows'], summary: { total: 1 } },
    { binding: 'exhausts the budget', bindingMs: 7_000, statements: ['timeout 2000', 'timeout 5000', 'bind'], summary: null },
  ])('re-arms the cash-summary statement timeout when Owner binding $binding', async ({ bindingMs, statements: expected, summary }) => {
    const clock = { now: 1_000 };
    const { metrics, statements, gate } = sectionHarness(clock);
    const deadlines = { readPreviewPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      statements.push('bind');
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
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { summary }]);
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
    const deadlines = {
      readPreviewPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        if (filter.view === 'upcoming') return { items: [], hasMore: false };
        controller.abort(reason);
        throw error ?? controller.signal.reason;
      },
    } as unknown as MembershipDeadlinesService;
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
    { during: 'the first section timeout', statement: 'timeout 2000', spendMs: 7_000, bindingMs: 0, budgetMs: 8_000, statements: ['timeout 2000'], written: [{ upcoming: null }, { expired: null }, { summary: null }], metrics: ['dashboard_sections_skipped', 'dashboard_sections_skipped', 'dashboard_sections_skipped'] },
    { during: 'the re-arm after Owner binding', statement: 'timeout 50', spendMs: 100, bindingMs: 6_950, budgetMs: 8_000, statements: ['timeout 2000', 'timeout 5000', 'bind', 'timeout 50'], written: [{ upcoming: { items: [], hasMore: false } }, { expired: { items: [], hasMore: false } }, { summary: null }], metrics: ['dashboard_sections_skipped'] },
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
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      statements.push('bind');
      clock.now += bindingMs;
      await beforeRows();
      statements.push('rows');
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), { readPreviewPage } as unknown as MembershipDeadlinesService, { readDashboardCashSummary } as unknown as FinancialReadService);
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

  it('starts no cash-summary rows when the request is cancelled while the timeout is re-armed', async () => {
    const clock = { now: 1_000 };
    const { metrics, statements, onExecute, gate } = sectionHarness(clock);
    const controller = new AbortController();
    const deadlines = { readPreviewPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const readDashboardCashSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      clock.now += 3_000;
      onExecute.hook = () => controller.abort(new DOMException('Client closed', 'AbortError'));
      await beforeRows();
      statements.push('rows');
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readDashboardCashSummary } as unknown as FinancialReadService);
    try {
      await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', controller.signal, () => undefined, async () => undefined, 9_000))
        .rejects.toMatchObject({ name: 'AbortError' });
      expect(statements).toEqual(['timeout 2000', 'timeout 5000', 'timeout 4000']);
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
    const deadlines = {
      readPreviewPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => ({ items: [], hasMore: false, view: filter.view }),
    } as unknown as MembershipDeadlinesService;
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
    expect(written).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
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
    const deadlines = { readPreviewPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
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
    );
    expect(readSummary).not.toHaveBeenCalled();
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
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
    const deadlines = {
      readPreviewPage: async () => ({ items: [], hasMore: false }),
    } as unknown as MembershipDeadlinesService;
    const readDashboardCashSummary = vi.fn(async () => ({ total: 1 }));
    const financial = { readDashboardCashSummary } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: string[] = [];

    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
      written.push(Object.keys(section)[0]!);
    });

    expect(written).toEqual(['workspace', 'upcoming', 'expired']);
    expect(readDashboardCashSummary).not.toHaveBeenCalled();
  });

  describe('paired deadline reads', () => {
    afterEach(() => {
      setActiveTelemetryRuntime(undefined);
    });

    type PairedPage = { items: { id: string }[]; hasMore: boolean; view?: string };

    function databaseError(message: string, code: string) {
      return Object.assign(new Error('Failed query'), {
        cause: Object.assign(new Error(message), { code }),
      });
    }

    function pairedHarness(
      clock: { now: number },
      options: { role?: 'owner' | 'manager' | 'custom'; siteIds?: string[] } = {},
    ) {
      vi.spyOn(scopeModule, 'resolveScopeWithWorkspace').mockResolvedValue({
        scope: {
          organizationId: ORGANIZATION,
          role: options.role ?? 'owner',
          siteIds: options.siteIds ?? [],
          organizationStatus: 'active',
          permissions: new Set(),
        },
        workspace: WORKSPACE as never,
      });
      vi.spyOn(performance, 'now').mockImplementation(() => clock.now);
      const metrics: string[] = [];
      const operations: string[] = [];
      const operationOutcomes: Array<{ operation: string; outcome: 'success' | 'error' }> = [];
      setActiveTelemetryRuntime({
        reportUnexpectedError: () => undefined,
        traceDatabaseOperation: async (operation, work) => {
          operations.push(operation);
          try {
            const result = await work(() => undefined);
            operationOutcomes.push({ operation, outcome: 'success' });
            return result;
          } catch (error) {
            operationOutcomes.push({ operation, outcome: 'error' });
            throw error;
          }
        },
        recordRequestMetric: (name) => { metrics.push(name); },
      });
      const dialect = new PgDialect();
      const timeouts: string[] = [];
      const events: string[] = [];
      const state = {
        savepoints: 0,
        effectiveTimeout: undefined as string | undefined,
        onExecute: undefined as ((timeout: string) => void) | undefined,
        atPair: { savepoints: 0, timeout: undefined as string | undefined, timeouts: [] as string[] },
      };
      const execute = async (query: SQL) => {
        const parsed = dialect.sqlToQuery(query);
        const timeout = /^SET LOCAL statement_timeout = '(\d+)ms'$/.exec(parsed.sql);
        if (timeout?.[1] !== undefined) {
          timeouts.push(timeout[1]);
          state.effectiveTimeout = timeout[1];
          events.push(`timeout:${timeout[1]}`);
          state.onExecute?.(timeout[1]);
          return [];
        }
        events.push(parsed.sql);
        return [];
      };
      const transaction = async (
        inner: (section: { execute: typeof execute }) => Promise<unknown>,
      ) => {
        const id = state.savepoints + 1;
        state.savepoints = id;
        events.push(`savepoint:${id}`);
        try {
          const result = await inner({ execute });
          events.push(`commit:${id}`);
          return result;
        } catch (error) {
          events.push(`rollback:${id}`);
          throw error;
        }
      };
      const tx = { execute, transaction };
      const gate = {
        withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) => {
          const result = await work(tx);
          events.push('transaction-finished');
          return result;
        },
      } as unknown as CredentialGateService;
      const readPreviewPage = vi.fn(async (
        _tx: unknown,
        _scope: unknown,
        filter: { view: string },
      ): Promise<PairedPage> => {
        events.push(`page:${filter.view}`);
        return { items: [{ id: filter.view }], hasMore: false, view: filter.view };
      });
      const readDashboardPreviews = vi.fn(async (
        _tx: unknown,
        _scope: unknown,
      ): Promise<{ upcoming: PairedPage; expired: PairedPage }> => {
        events.push('pair');
        state.atPair = {
          savepoints: state.savepoints,
          timeout: state.effectiveTimeout,
          timeouts: [...timeouts],
        };
        return {
          upcoming: { items: [{ id: 'upcoming' }], hasMore: false, view: 'upcoming' },
          expired: { items: [{ id: 'expired' }], hasMore: false, view: 'expired' },
        };
      });
      const readDashboardCashSummary = vi.fn(async () => {
        events.push('cash');
        return { total: 1 };
      });
      const service = new DashboardOverviewService(
        gate,
        RbacRolloutState.disabled(),
        { readDashboardPreviews, readPreviewPage } as unknown as MembershipDeadlinesService,
        { readDashboardCashSummary } as unknown as FinancialReadService,
      );
      service.deadlineReads = 'paired';
      return {
        service,
        metrics,
        operations,
        operationOutcomes,
        timeouts,
        events,
        state,
        readDashboardPreviews,
        readPreviewPage,
        readDashboardCashSummary,
      };
    }

    async function readPaired(
      service: DashboardOverviewService,
      clock: { now: number },
      controller = new AbortController(),
    ) {
      const written: object[] = [];
      await service.read(
        { id: 'user' },
        ORGANIZATION,
        '/dashboard-overview',
        controller.signal,
        () => undefined,
        async (section) => { written.push(section); },
        clock.now + 8_000,
      );
      return written;
    }

    it('streams workspace, one paired deadline read and independent cash summary in order', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      try {
        const written = await readPaired(harness.service, clock);
        expect(written.map((section) => Object.keys(section)[0])).toEqual(
          ['workspace', 'upcoming', 'expired', 'summary'],
        );
        expect(written[1]).toEqual({
          upcoming: { items: [{ id: 'upcoming' }], hasMore: false, view: 'upcoming' },
        });
        expect(written[2]).toEqual({
          expired: { items: [{ id: 'expired' }], hasMore: false, view: 'expired' },
        });
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).toHaveBeenCalledOnce();
        expect(harness.state.atPair).toEqual({
          savepoints: 1,
          timeout: '2000',
          timeouts: ['2000'],
        });
        expect(Number(harness.state.atPair.timeout)).toBeLessThanOrEqual(2_000);
        expect(harness.state.savepoints).toBe(2);
        expect(harness.timeouts).toEqual(['2000', '5000']);
        expect(harness.operations.filter((operation) => operation === 'dashboard_deadlines_pair'))
          .toHaveLength(1);
        expect(harness.operationOutcomes).toContainEqual({
          operation: 'dashboard_deadlines_pair',
          outcome: 'success',
        });
        expect(harness.operations).not.toContain('dashboard_upcoming');
        expect(harness.operations).not.toContain('dashboard_expired');
        expect(harness.metrics).toEqual([]);
        expect(written.filter((section) => 'upcoming' in section)).toHaveLength(1);
        expect(written.filter((section) => 'expired' in section)).toHaveLength(1);
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('writes the deadlines-only expired section after transaction release with one paired savepoint', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock, {
        role: 'manager',
        siteIds: ['00000000-0000-4000-8000-000000000002'],
      });
      try {
        const written: string[] = [];
        await harness.service.read(
          { id: 'user' },
          ORGANIZATION,
          '/dashboard-overview',
          new AbortController().signal,
          () => undefined,
          async (section) => {
            const key = Object.keys(section)[0]!;
            written.push(key);
            harness.events.push(`write:${key}`);
          },
          clock.now + 8_000,
        );
        expect(written).toEqual(['workspace', 'upcoming', 'expired']);
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).not.toHaveBeenCalled();
        expect(harness.state.savepoints).toBe(1);
        expect(harness.timeouts).toEqual(['2000']);
        expect(harness.events.indexOf('transaction-finished')).toBeGreaterThan(-1);
        expect(harness.events.indexOf('write:expired')).toBeGreaterThan(
          harness.events.indexOf('transaction-finished'),
        );
        expect(harness.events.at(-1)).toBe('write:expired');
        expect(harness.metrics).toEqual([]);
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('degrades a paired database timeout without retry and invalidates cached timeout state', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      const timeout = databaseError('canceling statement due to statement timeout', '57014');
      harness.readDashboardPreviews.mockImplementationOnce(async () => {
        harness.events.push('pair');
        harness.state.atPair = {
          savepoints: harness.state.savepoints,
          timeout: harness.state.effectiveTimeout,
          timeouts: [...harness.timeouts],
        };
        throw timeout;
      });
      try {
        const written = await readPaired(harness.service, clock);
        expect(written).toEqual([
          { workspace: WORKSPACE },
          { upcoming: null },
          { expired: null },
          { summary: { total: 1 } },
        ]);
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).toHaveBeenCalledOnce();
        expect(harness.state.savepoints).toBe(2);
        expect(harness.timeouts).toEqual(['2000', '5000']);
        expect(harness.events.indexOf('rollback:1')).toBeGreaterThan(-1);
        expect(harness.events.indexOf('rollback:1')).toBeLessThan(
          harness.events.indexOf('savepoint:2'),
        );
        expect(harness.metrics).toEqual(['dashboard_section_timeouts']);
        expect(harness.operationOutcomes).toContainEqual({
          operation: 'dashboard_deadlines_pair',
          outcome: 'error',
        });
        expect(harness.operations).not.toContain('dashboard_upcoming');
        expect(harness.operations).not.toContain('dashboard_expired');
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it.each(['22012', '42703'])('retries each original reader once with fresh savepoints and remaining budget after a recoverable paired %s failure', async (code) => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      const failure = databaseError('internal query failure', code);
      harness.readDashboardPreviews.mockImplementationOnce(async () => {
        harness.events.push('pair');
        clock.now += 6_500;
        throw failure;
      });
      try {
        const written = await readPaired(harness.service, clock);
        expect(written.map((section) => Object.keys(section)[0])).toEqual(
          ['workspace', 'upcoming', 'expired', 'summary'],
        );
        expect(written[1]).toEqual({
          upcoming: { items: [{ id: 'upcoming' }], hasMore: false, view: 'upcoming' },
        });
        expect(written[2]).toEqual({
          expired: { items: [{ id: 'expired' }], hasMore: false, view: 'expired' },
        });
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.events.filter((event) => event.startsWith('page:'))).toEqual(
          ['page:upcoming', 'page:expired'],
        );
        expect(harness.state.savepoints).toBe(3);
        expect(harness.timeouts).toEqual(['2000', '500']);
        expect(harness.events.indexOf('rollback:1')).toBeLessThan(
          harness.events.indexOf('savepoint:2'),
        );
        expect(harness.metrics).toEqual(['dashboard_section_recoveries']);
        expect(harness.metrics).not.toContain('dashboard_section_failures');
        expect(harness.metrics).not.toContain('dashboard_section_timeouts');
        expect(harness.operationOutcomes).toEqual(expect.arrayContaining([
          { operation: 'dashboard_deadlines_pair', outcome: 'error' },
          { operation: 'dashboard_upcoming', outcome: 'success' },
          { operation: 'dashboard_expired', outcome: 'success' },
        ]));
        expect(harness.operations.filter((operation) => operation === 'dashboard_upcoming'))
          .toHaveLength(1);
        expect(harness.operations.filter((operation) => operation === 'dashboard_expired'))
          .toHaveLength(1);
        expect(written.filter((section) => 'upcoming' in section)).toHaveLength(1);
        expect(written.filter((section) => 'expired' in section)).toHaveLength(1);
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('keeps the fallback upcoming section once when the fallback expired read fails', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      const pairedFailure = databaseError('division by zero', '22012');
      const expiredFailure = databaseError('undefined column', '42703');
      harness.readDashboardPreviews.mockImplementationOnce(async () => { throw pairedFailure; });
      harness.readPreviewPage.mockImplementation(async (_tx, _scope, filter) => {
        harness.events.push(`page:${filter.view}`);
        if (filter.view === 'expired') throw expiredFailure;
        return { items: [{ id: filter.view }], hasMore: false, view: filter.view };
      });
      try {
        const written = await readPaired(harness.service, clock);
        expect(written).toEqual([
          { workspace: WORKSPACE },
          { upcoming: { items: [{ id: 'upcoming' }], hasMore: false, view: 'upcoming' } },
          { expired: null },
          { summary: { total: 1 } },
        ]);
        expect(harness.events.filter((event) => event.startsWith('page:'))).toEqual(
          ['page:upcoming', 'page:expired'],
        );
        expect(harness.metrics).toEqual([
          'dashboard_section_recoveries',
          'dashboard_section_failures',
        ]);
        expect(harness.state.savepoints).toBe(3);
        expect(written.filter((section) => 'upcoming' in section)).toHaveLength(1);
        expect(written.filter((section) => 'expired' in section)).toHaveLength(1);
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it.each([
      {
        name: 'AggregateError nested statement timeout',
        error: new AggregateError([
          databaseError('canceling statement due to statement timeout', '57014'),
        ], 'statement failed'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'AggregateError nested authorization denial with database failure',
        error: new AggregateError([
          new CustomerDomainError('FORBIDDEN'),
          databaseError('division by zero', '22012'),
        ], 'mixed failure'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'statement timeout user cancellation',
        error: databaseError('canceling statement due to user request', '57014'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'statement timeout',
        error: databaseError('canceling statement due to statement timeout', '57014'),
        metric: 'dashboard_section_timeouts',
      },
      {
        name: 'lock timeout',
        error: databaseError('canceling statement due to lock timeout', '55P03'),
        metric: 'dashboard_section_timeouts',
      },
      {
        name: 'connect timeout',
        error: Object.assign(new Error('Failed query'), {
          cause: Object.assign(new Error('timeout exceeded when trying to connect'), {
            code: 'CONNECT_TIMEOUT',
          }),
        }),
        metric: 'dashboard_section_timeouts',
      },
      {
        name: 'connection failure',
        error: Object.assign(new Error('Failed query'), {
          cause: Object.assign(new Error('connect ECONNREFUSED'), { code: 'ECONNREFUSED' }),
        }),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'transient connectivity SQLSTATE',
        error: databaseError('connection failure', '08006'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'insufficient privilege',
        error: databaseError('permission denied', '42501'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'plain TypeError',
        error: new TypeError('Cannot read properties of undefined'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'plain Error',
        error: new Error('Savepoint rolled back'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'named AbortError',
        error: Object.assign(new Error('aborted'), { name: 'AbortError' }),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'named TimeoutError',
        error: Object.assign(new Error('timed out'), { name: 'TimeoutError' }),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'authorization denial',
        error: new CustomerDomainError('FORBIDDEN'),
        metric: 'dashboard_section_failures',
      },
      {
        name: 'credential gate denial',
        error: new CredentialGateReadException({
          statusCode: 403,
          code: 'FORBIDDEN',
          message: 'denied',
        }, 403),
        metric: 'dashboard_section_failures',
      },
    ])('does not retry separate readers after a paired $name', async ({ error, metric }) => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      harness.readDashboardPreviews.mockImplementationOnce(async () => { throw error; });
      try {
        const written = await readPaired(harness.service, clock);
        expect(written).toEqual([
          { workspace: WORKSPACE },
          { upcoming: null },
          { expired: null },
          { summary: { total: 1 } },
        ]);
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).toHaveBeenCalledOnce();
        expect(harness.metrics).toEqual([metric]);
        expect(harness.state.savepoints).toBe(2);
        expect(harness.operations).not.toContain('dashboard_upcoming');
        expect(harness.operations).not.toContain('dashboard_expired');
        expect(harness.operationOutcomes).toContainEqual({
          operation: 'dashboard_deadlines_pair',
          outcome: 'error',
        });
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('propagates client cancellation from a paired read without retrying separate readers', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      const controller = new AbortController();
      const reason = new DOMException('Client closed', 'AbortError');
      harness.readDashboardPreviews.mockImplementationOnce(async () => {
        controller.abort(reason);
        throw reason;
      });
      try {
        const written: object[] = [];
        await expect(harness.service.read(
          { id: 'user' },
          ORGANIZATION,
          '/dashboard-overview',
          controller.signal,
          () => undefined,
          async (section) => { written.push(section); },
          clock.now + 8_000,
        )).rejects.toBe(reason);
        expect(written).toEqual([{ workspace: WORKSPACE }]);
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).not.toHaveBeenCalled();
        expect(harness.metrics).toEqual(['dashboard_sections_cancelled']);
        expect(harness.operationOutcomes).toContainEqual({
          operation: 'dashboard_deadlines_pair',
          outcome: 'error',
        });
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('stops without retrying when the paired deadline setup exhausts the request budget', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      harness.state.onExecute = (timeout) => {
        if (timeout === '2000') clock.now = 8_000;
      };
      try {
        const written = await readPaired(harness.service, clock);
        expect(written).toEqual([
          { workspace: WORKSPACE },
          { upcoming: null },
          { expired: null },
          { summary: null },
        ]);
        expect(harness.readDashboardPreviews).not.toHaveBeenCalled();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).not.toHaveBeenCalled();
        expect(harness.state.savepoints).toBe(1);
        expect(harness.timeouts).toEqual(['2000']);
        expect(harness.metrics).toEqual([
          'dashboard_sections_skipped',
          'dashboard_sections_skipped',
        ]);
        expect(harness.operations).not.toContain('dashboard_deadlines_pair');
        expect(harness.operations).not.toContain('dashboard_upcoming');
        expect(harness.operations).not.toContain('dashboard_expired');
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });

    it('does not retry after a paired failure once the remaining request budget is exhausted', async () => {
      const clock = { now: 1_000 };
      const harness = pairedHarness(clock);
      const failure = databaseError('division by zero', '22012');
      harness.readDashboardPreviews.mockImplementationOnce(async () => {
        clock.now += 7_000;
        throw failure;
      });
      try {
        const written = await readPaired(harness.service, clock);
        expect(written).toEqual([
          { workspace: WORKSPACE },
          { upcoming: null },
          { expired: null },
          { summary: null },
        ]);
        expect(harness.readDashboardPreviews).toHaveBeenCalledOnce();
        expect(harness.readPreviewPage).not.toHaveBeenCalled();
        expect(harness.readDashboardCashSummary).not.toHaveBeenCalled();
        expect(harness.state.savepoints).toBe(1);
        expect(harness.timeouts).toEqual(['2000']);
        expect(harness.metrics).toEqual([
          'dashboard_section_failures',
          'dashboard_sections_skipped',
        ]);
        expect(harness.operations).not.toContain('dashboard_upcoming');
        expect(harness.operations).not.toContain('dashboard_expired');
      } finally {
        setActiveTelemetryRuntime(undefined);
      }
    });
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
      { readPreviewPage } as unknown as MembershipDeadlinesService,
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
    expect(resolveScope).toHaveBeenCalledWith(expect.anything(), { id: 'user' }, ORGANIZATION, expect.anything());
    expect(start).toHaveBeenCalledTimes(1);
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'summary']);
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
