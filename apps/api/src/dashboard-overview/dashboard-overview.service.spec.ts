import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, describe, expect, it, vi } from 'vitest';

import type { CredentialGateService } from '../auth/credential-gate.service.js';
import { RbacRolloutState } from '../authorization/rbac-rollout.js';
import * as scopeModule from '../customer-domain/scope/customer-scope.js';
import type { MembershipDeadlinesService } from '../membership-deadlines/membership-deadlines.service.js';
import type { FinancialReadService } from '../payments/financial-read.service.js';
import { DashboardOverviewService, orderedDelivery } from './dashboard-overview.service.js';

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

describe('DashboardOverviewService', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('bounds each section statement by its own limit and the remaining request budget', async () => {
    vi.spyOn(scopeModule, 'resolveScope').mockResolvedValue({
      organizationId: ORGANIZATION, role: 'owner', siteIds: [], organizationStatus: 'active', permissions: new Set(),
    });
    let clock = 1_000;
    vi.spyOn(performance, 'now').mockImplementation(() => clock);
    const dialect = new PgDialect();
    const timeouts: unknown[] = [];
    const section = { execute: async (query: SQL) => { timeouts.push(dialect.sqlToQuery(query).params[0]); return []; } };
    const gate = {
      withAllowedIdentityRead: async (_user: unknown, work: (tx: unknown) => Promise<unknown>) =>
        work({ transaction: (inner: (tx: unknown) => Promise<unknown>) => inner(section) }),
    } as unknown as CredentialGateService;
    const views: string[] = [];
    const deadlines = {
      readPage: async (_tx: unknown, _scope: unknown, filter: { view: string }) => {
        views.push(filter.view);
        clock += filter.view === 'upcoming' ? 3_000 : 4_000;
        return { items: [], hasMore: false };
      },
    } as unknown as MembershipDeadlinesService;
    const readSummary = vi.fn(async () => ({ total: 1 }));
    const service = new DashboardOverviewService(gate, RbacRolloutState.disabled(), deadlines, { readSummary } as unknown as FinancialReadService);
    const written: object[] = [];

    await service.read({ id: 'user' }, ORGANIZATION, '/dashboard-overview', new AbortController().signal, () => undefined, async (part) => {
      written.push(part);
    });

    expect(timeouts).toEqual(['2000', '2000', '750']);
    expect(views).toEqual(['upcoming', 'expired']);
    expect(readSummary).toHaveBeenCalledOnce();
    expect(written.at(-1)).toEqual({ summary: { total: 1 } });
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
    expect(written).toEqual([]);
    slowReader.resolve();
    await reading;
    expect(written).toEqual(['upcoming', 'expired', 'summary']);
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

    expect(written).toEqual(['upcoming', 'expired']);
    expect(readSummary).not.toHaveBeenCalled();
  });
});
