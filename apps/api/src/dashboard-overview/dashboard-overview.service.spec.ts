import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import * as scopeModule from '../customer-domain/scope/customer-scope.js';
import * as workspaceModule from '../me/selected-workspace.js';
import type { MembershipDeadlinesService } from '../membership-deadlines/membership-deadlines.service.js';
import type { FinancialReadService } from '../payments/financial-read.service.js';
import { setActiveTelemetryRuntime } from '../telemetry/telemetry.runtime.js';
import { DashboardOverviewService, orderedDelivery } from './dashboard-overview.service.js';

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
} as const;

describe('DashboardOverviewService', () => {
  beforeEach(() => {
    vi.spyOn(workspaceModule, 'loadSelectedWorkspace').mockResolvedValue(WORKSPACE as never);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('streams the selected workspace first and refuses before headers when it is withheld', async () => {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set(),
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }) }),
    } as unknown as CredentialGateService;
    const deadlines = { readPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const financial = { readSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: object[] = [];
    const start = vi.fn();
    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, start, async (section) => {
      written.push(section);
    });
    expect(written[0]).toEqual({ workspace: WORKSPACE });
    expect(written.map((section) => Object.keys(section)[0])).toEqual(['workspace', 'upcoming', 'expired', 'summary']);

    vi.mocked(workspaceModule.loadSelectedWorkspace).mockResolvedValueOnce(null);
    const refusedStart = vi.fn();
    const refused: object[] = [];
    await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, refusedStart, async (section) => {
      refused.push(section);
    })).rejects.toMatchObject({ response: { code: 'FORBIDDEN' } });
    expect(refusedStart).not.toHaveBeenCalled();
    expect(refused).toEqual([]);
  });

  it('bounds each section statement by the controller deadline and attributes degraded sections by cause', async () => {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set(),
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
      readPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        clock += advance[filter.view] ?? 0;
        const error = failure[filter.view];
        if (error) throw error;
        return { items: [], hasMore: false };
      },
    } as unknown as MembershipDeadlinesService;
    const readSummary = vi.fn(async () => ({ total: 1 }));
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readSummary } as unknown as FinancialReadService);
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
      expect(readSummary).toHaveBeenCalledOnce();
      expect(metrics).toEqual(['dashboard_section_timeouts', 'dashboard_section_failures', 'dashboard_sections_skipped']);
    } finally {
      setActiveTelemetryRuntime(undefined);
    }
  });
  function sectionHarness(clock: { now: number }) {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set(),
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

  it('rebinds the next section if the first savepoint rejects after its callback', async () => {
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
    const readPage = async () => {
      observed.push(effective);
      return { items: [], hasMore: false };
    };
    const readSummary = async () => {
      observed.push(effective);
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), { readPage } as unknown as MembershipDeadlinesService, { readSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000);
      expect(observed).toEqual(['2000', '2000', '5000']);
      expect(statements).toEqual(['timeout 2000', 'timeout 2000', 'timeout 5000']);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: null }, { expired: { items: [], hasMore: false } }, { summary: { total: 1 } }]);
      expect(metrics).toEqual(['dashboard_section_failures']);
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
    const deadlines = { readPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const readSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      statements.push('bind');
      clock.now += bindingMs;
      await beforeRows();
      statements.push('rows');
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readSummary } as unknown as FinancialReadService);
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
      readPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        if (filter.view === 'upcoming') return { items: [], hasMore: false };
        controller.abort(reason);
        throw error ?? controller.signal.reason;
      },
    } as unknown as MembershipDeadlinesService;
    const readSummary = vi.fn();
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readSummary } as unknown as FinancialReadService);
    const written: object[] = [];
    try {
      await expect(service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', controller.signal, () => undefined, async (part) => {
        written.push(part);
      }, 9_000)).rejects.toBe(reason);
      expect(metrics).toEqual([metric]);
      expect(written).toEqual([{ workspace: WORKSPACE }, { upcoming: { items: [], hasMore: false } }]);
      expect(readSummary).not.toHaveBeenCalled();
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
    vi.spyOn(scopeModule, 'resolveScope').mockImplementation(async () => {
      statements.push('scope');
      return { organizationId: ORGANIZATION, role: 'custom', siteIds: [], organizationStatus: 'active', permissions: new Set() };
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
    const readPage = vi.fn(async () => {
      statements.push('page');
      return { items: [], hasMore: false };
    });
    const readSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      statements.push('bind');
      clock.now += bindingMs;
      await beforeRows();
      statements.push('rows');
      return { total: 1 };
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), { readPage } as unknown as MembershipDeadlinesService, { readSummary } as unknown as FinancialReadService);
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
    const deadlines = { readPage: async () => ({ items: [], hasMore: false }) } as unknown as MembershipDeadlinesService;
    const readSummary = async (_tx: unknown, _scope: unknown, beforeRows: () => Promise<void>) => {
      clock.now += 3_000;
      onExecute.hook = () => controller.abort(new DOMException('Client closed', 'AbortError'));
      await beforeRows();
      statements.push('rows');
    };
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readSummary } as unknown as FinancialReadService);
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
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set(),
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
      readPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => ({ items: [], hasMore: false, view: filter.view }),
    } as unknown as MembershipDeadlinesService;
    const financial = { readSummary: async () => ({ total: 1 }) } as unknown as FinancialReadService;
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
  it('never reads or streams the cash summary for a legacy Manager', async () => {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'manager', siteIds: ['00000000-0000-4000-8000-000000000002'], organizationStatus: 'active', permissions: new Set(),
    });
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (section: unknown) => Promise<unknown>) => inner({ execute: async () => [] }) }),
    } as unknown as CredentialGateService;
    const deadlines = {
      readPage: async () => ({ items: [], hasMore: false }),
    } as unknown as MembershipDeadlinesService;
    const readSummary = vi.fn(async () => ({ total: 1 }));
    const financial = { readSummary } as unknown as FinancialReadService;
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, financial);
    const written: string[] = [];

    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (section) => {
      written.push(Object.keys(section)[0]!);
    });

    expect(written).toEqual(['workspace', 'upcoming', 'expired']);
    expect(readSummary).not.toHaveBeenCalled();
  });
});
