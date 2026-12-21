import { describe, expect, it, vi } from 'vitest';

import type { DatabaseService } from '../database/database.service.js';
import {
  DemoRequestError,
  type DemoRequestInput,
} from './demo-requests.contract.js';
import { DemoRequestsService } from './demo-requests.service.js';
import { demoRequestFingerprint } from './demo-requests.validation.js';

const INPUT: DemoRequestInput = {
  fullName: 'Salma El Amrani',
  email: 'salma@example.ma',
  phone: '+212612345678',
  gymName: 'Atlas Gym',
};

const KEY = '00000000-0000-4000-8000-000000000001';

/**
 * The service calls `tx.execute` in a fixed order: cleanup, global counter
 * (set_config + upsert), address counter (set_config + upsert), the
 * transaction-local key setting, the application insert, the receipt insert
 * and — only on the retry path — the receipt read.
 *
 * The application insert answers with an affected row count instead of a
 * returned row: a returned row would have to satisfy the table's SELECT
 * policies, and a public transaction has none.
 */
function serviceWithResults(results: unknown[]): DemoRequestsService {
  const queue = [...results];
  const tx = {
    execute: vi.fn(async () => {
      if (queue.length === 0) throw new Error('unexpected extra query');
      const next = queue.shift();
      if (next instanceof Error) throw next;
      return next;
    }),
  };
  const database = {
    withAnonymousWrite: (work: (tx: unknown) => Promise<unknown>) => work(tx),
  } as unknown as DatabaseService;
  return new DemoRequestsService(database);
}

/** cleanup, global set_config + upsert, address set_config + upsert. */
const quotaCalls = (global: unknown, address: unknown) => [
  undefined,
  undefined,
  [global],
  undefined,
  [address],
];

const quotaOk = [
  ...quotaCalls(
    { request_count: 1, retry_after_seconds: 3600 },
    { request_count: 1, retry_after_seconds: 600 },
  ),
  undefined,
];

describe('DemoRequestsService', () => {
  it('creates exactly one pending request for a new key', async () => {
    const service = serviceWithResults([...quotaOk, { count: 1 }, undefined]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).resolves.toEqual({
      kind: 'created',
    });
  });

  it('reports a same-key/same-body retry as replayed', async () => {
    const service = serviceWithResults([
      ...quotaOk,
      { count: 0 },
      [{ request_fingerprint: demoRequestFingerprint(INPUT) }],
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).resolves.toEqual({
      kind: 'replayed',
    });
  });

  it('rejects a same-key/different-body retry without reading applicant data', async () => {
    const service = serviceWithResults([
      ...quotaOk,
      { count: 0 },
      [{ request_fingerprint: 'f'.repeat(64) }],
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'IDEMPOTENCY_CONFLICT',
      status: 409,
    });
  });

  it('records the receipt of a request created before the receipt relation existed', async () => {
    // The receipt read finds nothing, the application row carries the digest,
    // and the missing receipt is written so later retries use the receipt
    // surface.
    const service = serviceWithResults([
      ...quotaOk,
      { count: 0 },
      [],
      [{ request_fingerprint: demoRequestFingerprint(INPUT) }],
      undefined,
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).resolves.toEqual({
      kind: 'replayed',
    });
  });

  it('reports a missing receipt as a service failure, never as success', async () => {
    const service = serviceWithResults([...quotaOk, { count: 0 }, [], []]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    });
  });

  it('fails closed when the insert reports no affected row count', async () => {
    const service = serviceWithResults([...quotaOk, {}]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    });
  });

  it('rate limits on the global counter with a retry hint', async () => {
    const service = serviceWithResults([
      undefined,
      undefined,
      [{ request_count: 61, retry_after_seconds: 120 }],
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      body: { retryAfterSeconds: 120 },
    });
  });

  it('rate limits on the per-address counter', async () => {
    const service = serviceWithResults([
      undefined,
      undefined,
      [{ request_count: 1, retry_after_seconds: 3600 }],
      undefined,
      [{ request_count: 6, retry_after_seconds: 300 }],
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'RATE_LIMITED',
      body: { retryAfterSeconds: 300 },
    });
  });
  it.each([
    [new Error('connection terminated')],
    [Object.assign(new Error('timeout'), { code: '57014' })],
  ])('maps an unexpected database failure to 503', async (failure) => {
    const service = serviceWithResults([failure]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).rejects.toMatchObject({
      code: 'SERVICE_UNAVAILABLE',
      status: 503,
    });
  });

  it('skips expired quota cleanup on subsequent requests inside the cooldown window', async () => {
    const service = serviceWithResults([
      ...quotaOk,
      { count: 1 },
      undefined,
      undefined,
      [{ request_count: 2, retry_after_seconds: 3600 }],
      undefined,
      [{ request_count: 2, retry_after_seconds: 600 }],
      undefined,
      { count: 1 },
      undefined,
    ]);
    await expect(service.submit(INPUT, KEY, '203.0.113.7')).resolves.toEqual({ kind: 'created' });
    await expect(service.submit(INPUT, '00000000-0000-4000-8000-000000000002', '203.0.113.7')).resolves.toEqual({ kind: 'created' });
  });

  it('does not leak a driver message into the error', async () => {
    const service = serviceWithResults([
      new Error('password authentication failed for user "gymtrack_runtime"'),
    ]);
    const error = await service
      .submit(INPUT, KEY, '203.0.113.7')
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(DemoRequestError);
    expect(String((error as Error).message)).not.toContain('password');
    expect(String((error as Error).message)).not.toContain('gymtrack_runtime');
  });
});
