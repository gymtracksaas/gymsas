import { describe, expect, it, vi } from 'vitest';
import { archiveConnectionOptions, runArchiveJob } from '../database/archive-transactions.js';
import { archiveSchedule, decideArchive, type ArchiveCandidate } from './archive-decision.js';
import { runArchiveWorker } from './archive-worker.js';

const lease = vi.hoisted(() => vi.fn());

vi.mock('postgres', () => ({
  default: () => ({
    begin: (work: (tx: unknown) => unknown) => work(async (_sql: unknown, owner?: string) =>
      owner ? lease(owner) : [{ permitted: true, acquired: true }]),
    end: vi.fn(),
  }),
}));

const candidate: ArchiveCandidate = {
  registeredOn: '2024-01-01',
  coverageEndsOn: '2025-08-31',
  returnedOn: null,
  keptOn: null,
  paidOn: null,
  archived: false,
  organizationStatus: 'active',
  revision: '42',
  notice: null,
};

describe('automatic member archive', () => {
  it('requires a fresh notice even for an overdue first run', () => {
    expect(decideArchive(candidate, new Date('2026-03-01T02:00Z'))).toMatchObject({
      action: 'notify', anchorOn: '2025-08-31', reason: 'coverage_ended', archiveOn: '2026-03-09',
      keepsNotice: false, nextActionAt: new Date('2026-03-09T00:00Z'),
    });
  });
});

describe('archive eligibility', () => {
  it.each([
    [{}, '2026-02-28', '2026-02-20'],
    [{ coverageEndsOn: '2023-08-31', registeredOn: '2023-01-01' }, '2024-02-29', '2024-02-21'],
    [{ coverageEndsOn: null }, '2024-07-01', '2024-06-23'],
    [{ registeredOn: '2025-10-31' }, '2026-04-30', '2026-04-22'],
    [{ returnedOn: '2025-09-01' }, '2026-03-01', '2026-02-21'],
    [{ keptOn: '2026-02-27' }, '2026-08-27', '2026-08-19'],
    [{ keptOn: '2026-02-27', paidOn: '2026-03-02' }, '2026-09-02', '2026-08-25'],
  ] as const)('uses the latest calendar anchor for %j', (changes, archiveOn, notifyOn) => {
    expect(archiveSchedule({ ...candidate, ...changes })).toMatchObject({ archiveOn, notifyOn });
  });

  it('covers the issue anchor table', () => {
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2026-01-10' }).archiveOn).toBe('2026-07-10');
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2026-05-10', paidOn: null }).archiveOn).toBe('2026-11-10');
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2026-01-10', keptOn: '2026-01-10', returnedOn: '2026-01-10' }))
      .toMatchObject({ archiveOn: '2026-07-10', reason: 'coverage_ended' });
    expect(archiveSchedule({ ...candidate, coverageEndsOn: null, registeredOn: '2024-01-01', returnedOn: '2024-01-01' }))
      .toMatchObject({ archiveOn: '2024-07-01', reason: 'returned' });
    expect(archiveSchedule({ ...candidate, coverageEndsOn: null, registeredOn: '2024-01-01', keptOn: '2024-01-01' }))
      .toMatchObject({ archiveOn: '2024-07-01', reason: 'kept' });
    expect(archiveSchedule({ ...candidate, coverageEndsOn: null, registeredOn: '2024-01-01', paidOn: '2024-01-01' }))
      .toMatchObject({ archiveOn: '2024-07-01', reason: 'kept' });
  });

  const notified = { ...candidate, notice: { revision: '42', deliveredAt: new Date('2026-03-01T03:23Z') } };
  const due = new Date('2026-03-09T03:23Z');

  it('waits for the announced date even when the nightly run starts earlier in its hour', () => {
    const announced = new Date('2026-03-09T00:00Z');
    expect(decideArchive(notified, new Date(announced.getTime() - 1))).toMatchObject({
      action: 'wait', keepsNotice: true, nextActionAt: announced,
    });
    expect(decideArchive(notified, new Date('2026-03-09T02:01Z')).action).toBe('archive');
    expect(decideArchive(notified, due)).toMatchObject({ action: 'archive', keepsNotice: false });
  });

  it('uses the effective date when a notice is sent after the six-month date', () => {
    const member = {
      ...candidate,
      coverageEndsOn: '2026-01-10',
      notice: { revision: '42', deliveredAt: new Date('2026-07-10T03:00Z') },
    };
    expect(decideArchive(member, new Date('2026-07-17T03:00Z'))).toMatchObject({
      action: 'wait', archiveOn: '2026-07-18', keepsNotice: true,
    });
    expect(decideArchive(member, new Date('2026-07-18T03:00Z')).action).toBe('archive');
  });

  it('uses Casablanca midnight for the notice window', () => {
    const member = { ...candidate, coverageEndsOn: '2026-01-10' };
    expect(decideArchive(member, new Date('2026-07-01T22:59Z'))).toMatchObject({
      action: 'wait', nextActionAt: new Date('2026-07-01T23:00:00.000Z'), keepsNotice: false,
    });
    expect(decideArchive(member, new Date('2026-07-01T23:00Z')).action).toBe('notify');
  });

  it('never acts on stale notices, renewed coverage, suspended gyms or archived members', () => {
    expect(decideArchive({ ...notified, revision: '43' }, due).action).toBe('notify');
    expect(decideArchive({ ...notified, coverageEndsOn: '2026-04-01' }, due)).toMatchObject({
      action: 'wait', keepsNotice: false,
    });
    expect(decideArchive({ ...notified, paidOn: '2026-03-02' }, due)).toMatchObject({
      action: 'wait', keepsNotice: false, keptOn: '2026-03-02',
    });
    expect(decideArchive({ ...notified, organizationStatus: 'suspended' }, due)).toMatchObject({
      action: 'park', nextActionAt: null,
    });
    expect(decideArchive({ ...notified, archived: true }, due)).toMatchObject({
      action: 'remove', nextActionAt: null,
    });
  });

  it('handles month ends, leap years and offset changes across Ramadan', () => {
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2027-08-31' }).archiveOn).toBe('2028-02-29');
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2026-08-31' }).archiveOn).toBe('2027-02-28');
    expect(archiveSchedule({ ...candidate, coverageEndsOn: '2027-01-31' }).archiveOn).toBe('2027-07-31');
    const member = {
      ...candidate,
      coverageEndsOn: '2024-07-10',
      notice: { revision: '42', deliveredAt: new Date('2025-03-01T02:00:00Z') },
    };
    expect(decideArchive(member, new Date('2025-03-08T23:59:59Z')).action).toBe('wait');
    expect(decideArchive(member, new Date('2025-03-09T00:00:00Z')).action).toBe('archive');
  });

  it('fails closed on invalid dates', () => {
    expect(() => decideArchive({ ...notified, coverageEndsOn: '2026-02-30' }, due)).toThrow();
    expect(() => decideArchive({ ...candidate, notice: { revision: '42', deliveredAt: new Date(NaN) } }, due)).toThrow();
  });
});

describe('archive worker', () => {
  const request = { method: 'GET', authorization: 'Bearer test' };
  it('denies invalid requests before attempting a transaction', async () => {
    const transact = vi.fn();
    for (const invalid of [{}, { ...request, method: 'POST' }, { ...request, authorization: 'Bearer other' }]) {
      expect(await runArchiveWorker(invalid, 'test', transact)).toBe('denied');
    }
    expect(await runArchiveWorker(request, undefined, transact)).toBe('denied');
    expect(transact).not.toHaveBeenCalled();
  });

  it('passes scoped decisions to a single bounded transaction', async () => {
    const result = await runArchiveWorker(request, 'test', async (limit, decide) => {
      expect(limit).toBe(25);
      const row = { ...candidate, memberId: 'm', organizationId: 'g' };
      const now = new Date('2026-03-10T12:00Z');
      expect(decide([row], now)).toMatchObject([{ memberId: 'm', organizationId: 'g', revision: '42', action: 'notify' }]);
      expect(() => decide(Array.from({ length: 26 }, () => row), now)).toThrow();
      return 'drained';
    });
    expect(result).toBe('drained');
  });

  it('leaves remaining work pending instead of starting another transaction near the deadline', async () => {
    const clock = vi.spyOn(performance, 'now').mockReturnValue(0);
    try {
      const transact = vi.fn(async () => {
        clock.mockReturnValue(46_000);
        return 'more' as const;
      });
      expect(await runArchiveWorker(request, 'test', transact)).toBe('pending');
      expect(transact).toHaveBeenCalledTimes(1);
    } finally {
      clock.mockRestore();
    }
  });

  it('stops on contention and surfaces transaction failure', async () => {
    expect(await runArchiveWorker(request, 'test', async () => 'busy')).toBe('busy');
    await expect(runArchiveWorker(request, 'test', async () => { throw new Error('rollback'); })).rejects.toThrow('rollback');
  });
});

describe('archive connection boundary', () => {
  const url = 'postgresql://gymtrack_archive.example:fake@aws-0-eu.pooler.supabase.com:6543/postgres';

  it('rejects unauthorized work before resolving database credentials', async () => {
    expect(await runArchiveJob({}, undefined, '', { processBatch: vi.fn() })).toBe('denied');
  });

  it('requires the same run owner across transactions and excludes a competing invocation', async () => {
    const request = { method: 'GET', authorization: 'Bearer test' };
    let owner: string | undefined;
    lease.mockImplementation((id: string) => {
      owner ??= id;
      return id === owner ? [{ singleton: true }] : [];
    });
    const processBatch = vi.fn<() => Promise<'more' | 'drained'>>()
      .mockResolvedValueOnce('more').mockResolvedValue('drained');
    const store = { processBatch };
    expect(await runArchiveJob(request, 'test', url, store)).toBe('drained');
    expect(await runArchiveJob(request, 'test', url, store)).toBe('busy');
    expect(lease).toHaveBeenCalledTimes(3);
    expect(processBatch).toHaveBeenCalledTimes(2);
  });

  it('isolates the worker and prevents connection options overriding the pool limit', () => {
    const config = archiveConnectionOptions(url + '?max=20&sslmode=disable');
    expect(config.connection).toBe(url);
    expect(config.options).toMatchObject({ max: 1, prepare: false, fetch_types: false, ssl: { rejectUnauthorized: true } });
    expect(() => archiveConnectionOptions(url.replace('gymtrack_archive', 'gymtrack_runtime'))).toThrow();
    expect(() => archiveConnectionOptions(url.replace('@aws', '@other.invalid,aws'))).toThrow();
    expect(() => archiveConnectionOptions(url.replace('6543', '5432'))).toThrow();
    expect(() => archiveConnectionOptions(url.replace('.supabase.com', '.supabase.com.invalid'))).toThrow();
  });
});
