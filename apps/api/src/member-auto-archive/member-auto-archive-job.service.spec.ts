import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { ConfigService } from '@nestjs/config';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MemberAutoArchiveJobService } from './member-auto-archive-job.service.js';

const runArchiveJob = vi.hoisted(() => vi.fn());
const reportArchiveAlert = vi.hoisted(() => vi.fn());

vi.mock('../database/archive-transactions.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../database/archive-transactions.js')>();
  return { ...actual, runArchiveJob, reportArchiveAlert };
});

const connection = 'postgresql://gymtrack_archive.project:fake@aws-0-eu.pooler.supabase.com:6543/postgres';
const secret = '0123456789abcdef0123456789abcdef';
const request = { method: 'GET', authorization: `Bearer ${secret}` };

function service(overrides: Record<string, unknown> = {}) {
  return new MemberAutoArchiveJobService(new ConfigService({
    AUTO_ARCHIVE_ENABLED: 'true',
    CRON_SECRET: secret,
    ARCHIVE_DATABASE_URL: connection,
    ...overrides,
  }));
}

describe('automatic archive job endpoint settings', () => {
  beforeEach(() => {
    runArchiveJob.mockReset();
    reportArchiveAlert.mockReset();
    reportArchiveAlert.mockResolvedValue(1);
  });

  it('answers not found while the feature is off without starting a run', async () => {
    for (const enabled of [undefined, 'false', 'TRUE', '1']) {
      await expect(service({ AUTO_ARCHIVE_ENABLED: enabled }).run(request))
        .rejects.toMatchObject({ status: 404, response: { code: 'NOT_FOUND' } });
    }
    expect(runArchiveJob).not.toHaveBeenCalled();
    expect(reportArchiveAlert).not.toHaveBeenCalled();
  });

  it('refuses bad bearer credentials before starting a run', async () => {
    for (const invalid of [
      { method: 'GET', authorization: undefined },
      { method: 'GET', authorization: 'Bearer wrong-secret-0123456789' },
      { method: 'POST', authorization: `Bearer ${secret}` },
    ]) {
      await expect(service().run(invalid)).rejects.toMatchObject({ status: 401 });
    }
    expect(runArchiveJob).not.toHaveBeenCalled();
  });

  it('fails closed on a weak secret or unusable archive connection without connecting', async () => {
    await expect(service({ CRON_SECRET: 'too-short' }).run(request)).rejects.toThrow('not configured');
    await expect(service({ CRON_SECRET: undefined }).run(request)).rejects.toThrow('not configured');
    await expect(service({ CRON_SECRET: `${secret} ` }).run(request)).rejects.toThrow('not configured');
    await expect(service({ ARCHIVE_DATABASE_URL: '' }).run({ method: 'GET', authorization: `Bearer ${secret}` }))
      .rejects.toThrow('not configured');
    await expect(service({ ARCHIVE_DATABASE_URL: connection.replace('6543', '5432') }).run(request))
      .rejects.toThrow('pooler');
    expect(runArchiveJob).not.toHaveBeenCalled();
    expect(reportArchiveAlert).not.toHaveBeenCalled();
  });
});

describe('automatic archive job run report', () => {
  beforeEach(() => {
    runArchiveJob.mockReset();
    reportArchiveAlert.mockReset();
    reportArchiveAlert.mockResolvedValue(1);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('logs one run line and reports a missed run when the previous batch is over thirty hours old', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    runArchiveJob.mockImplementation(async (
      _request: unknown,
      _secret: unknown,
      _connection: unknown,
      _store: unknown,
      hooks: { onBatch?: (summary: unknown) => void },
    ) => {
      const old = new Date(Date.now() - 31 * 60 * 60 * 1000);
      hooks.onBatch?.({
        outcome: 'more', claimed: 2, deferred: 1, noticed: 1, archived: 0, waiting: 1, requeued: 0,
        previousBatchAt: old,
      });
      hooks.onBatch?.({
        outcome: 'drained', claimed: 1, deferred: 0, noticed: 0, archived: 1, waiting: 0, requeued: 0,
        previousBatchAt: new Date(),
      });
      return 'drained';
    });

    await expect(service().run(request)).resolves.toEqual({ outcome: 'drained' });
    expect(reportArchiveAlert).toHaveBeenCalledWith(connection, 'missed');
    expect(log).toHaveBeenCalledTimes(1);
    const line = JSON.parse(String(log.mock.calls[0]?.[0])) as Record<string, unknown>;
    expect(line).toMatchObject({
      event: 'member_auto_archive_run', outcome: 'drained', batches: 2, noticed: 1, archived: 1, deferred: 1,
    });
    expect(typeof line.durationMs).toBe('number');
    expect(Number(line.gapHours)).toBeGreaterThan(30);
  });

  it('reports pending work as a backlog and logs a busy run', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    runArchiveJob.mockImplementationOnce(async (
      _request: unknown,
      _secret: unknown,
      _connection: unknown,
      _store: unknown,
      hooks: { onBatch?: (summary: unknown) => void },
    ) => {
      hooks.onBatch?.({
        outcome: 'more', claimed: 25, deferred: 0, noticed: 10, archived: 2, waiting: 13, requeued: 0,
        previousBatchAt: new Date(Date.now() - 60 * 60 * 1000),
      });
      return 'pending';
    });
    await expect(service().run(request)).resolves.toEqual({ outcome: 'pending' });
    expect(reportArchiveAlert).toHaveBeenCalledWith(connection, 'backlog');

    runArchiveJob.mockResolvedValueOnce('busy');
    await expect(service().run(request)).resolves.toEqual({ outcome: 'busy' });
    const busyLine = JSON.parse(String(log.mock.calls.at(-1)?.[0])) as Record<string, unknown>;
    expect(busyLine).toMatchObject({ outcome: 'busy', batches: 0, gapHours: null });
  });

  it('reports a failed run best-effort in a new transaction and rethrows the failure', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    runArchiveJob.mockRejectedValue(new Error('batch failed'));
    reportArchiveAlert.mockRejectedValue(new Error('alert unavailable'));
    await expect(service().run(request)).rejects.toThrow('batch failed');
    expect(reportArchiveAlert).toHaveBeenCalledWith(connection, 'failed');
    expect(log).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(log.mock.calls[0]?.[0]))).toMatchObject({ outcome: 'failed', batches: 0 });
  });
});

describe('automatic archive scheduling', () => {
  it('registers no cron entry in the API deployment configuration', () => {
    for (const relative of ['../../vercel.json', '../../bundle.mjs']) {
      const source = readFileSync(fileURLToPath(new URL(relative, import.meta.url)), 'utf8');
      expect(source).not.toContain('crons');
    }
  });
});
