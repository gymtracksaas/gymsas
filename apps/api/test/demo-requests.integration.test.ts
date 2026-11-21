import { ConfigService } from '@nestjs/config';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { DatabaseService } from '../src/database/database.service.js';
import { DemoRequestError } from '../src/demo-requests/demo-requests.contract.js';
import { DemoRequestsService } from '../src/demo-requests/demo-requests.service.js';
import {
  demoRequestFingerprint,
  demoRequestKeyHash,
} from '../src/demo-requests/demo-requests.validation.js';
import {
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const INPUT = {
  fullName: 'Salma El Amrani',
  email: 'salma@example.ma',
  phone: '+212612345678',
  gymName: 'Atlas Gym',
};

function key(n: number): string {
  return `10000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
}

describe('demo request intake against real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let service: DemoRequestsService;
  let runtime: ReturnType<typeof postgres>;
  let port: number;
  let sequence = 0;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ observer: true });
    service = new DemoRequestsService(harness.database);
    const [server] = await harness.admin`SELECT inet_server_port() AS port`;
    port = Number(server.port);
    runtime = postgres({
      host: '127.0.0.1',
      port,
      database: harness.databaseName,
      user: 'gymtrack_runtime',
      max: 2,
      onnotice: () => {},
    });
  });

  afterAll(async () => {
    await runtime?.end({ timeout: 5 });
    await harness?.close();
  });

  function nextKey(): string {
    sequence += 1;
    return key(sequence);
  }

  async function requestCount(): Promise<number> {
    const [row] = await harness.admin`SELECT count(*)::int AS count FROM private.demo_requests`;
    return Number(row.count);
  }

  it('creates one pending request with zero Auth, organization or staff side effects', async () => {
    const idempotencyKey = nextKey();
    const before = await harness.admin`SELECT
      (SELECT count(*)::int FROM auth.users) AS auth_users,
      (SELECT count(*)::int FROM app.organizations) AS organizations,
      (SELECT count(*)::int FROM app.staff_memberships) AS staff`;
    const beforeRows = await requestCount();

    await expect(
      service.submit(INPUT, idempotencyKey, '203.0.113.10'),
    ).resolves.toEqual({ kind: 'created' });

    const after = await harness.admin`SELECT
      (SELECT count(*)::int FROM auth.users) AS auth_users,
      (SELECT count(*)::int FROM app.organizations) AS organizations,
      (SELECT count(*)::int FROM app.staff_memberships) AS staff`;
    expect(after).toEqual(before);
    expect(await requestCount()).toBe(beforeRows + 1);

    const [row] = await harness.admin`SELECT * FROM private.demo_requests
      WHERE idempotency_key_hash = ${demoRequestKeyHash(idempotencyKey)}`;
    expect(row).toMatchObject({
      full_name: INPUT.fullName,
      email: INPUT.email,
      phone: INPUT.phone,
      gym_name: INPUT.gymName,
      status: 'pending',
      decision_version: 0,
      decided_at: null,
      decided_by_auth_user_id: null,
      idempotency_key_hash: demoRequestKeyHash(idempotencyKey),
      request_fingerprint: demoRequestFingerprint(INPUT),
    });
    expect(row.submitted_at).toBeInstanceOf(Date);
    expect(row.updated_at).toBeInstanceOf(Date);
    expect(row.id).toMatch(
      /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
    );
  });

  it('collapses a same-key/same-body retry into one row', async () => {
    const idempotencyKey = nextKey();
    const before = await requestCount();
    await expect(
      service.submit(INPUT, idempotencyKey, '203.0.113.11'),
    ).resolves.toEqual({ kind: 'created' });
    await expect(
      service.submit(INPUT, idempotencyKey, '203.0.113.11'),
    ).resolves.toEqual({ kind: 'replayed' });
    expect(await requestCount()).toBe(before + 1);
  });

  it('rejects a same-key/different-body retry without changing the existing row', async () => {
    const idempotencyKey = nextKey();
    await service.submit(INPUT, idempotencyKey, '203.0.113.12');
    const [before] = await harness.admin`SELECT * FROM private.demo_requests
      WHERE idempotency_key_hash = ${demoRequestKeyHash(idempotencyKey)}`;

    await expect(
      service.submit({ ...INPUT, gymName: 'Rif Gym' }, idempotencyKey, '203.0.113.12'),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });

    const [after] = await harness.admin`SELECT * FROM private.demo_requests
      WHERE idempotency_key_hash = ${demoRequestKeyHash(idempotencyKey)}`;
    expect(after).toEqual(before);
  });

  it('records two distinct submissions for the same email (approved D4 policy)', async () => {
    const first = nextKey();
    const second = nextKey();
    const before = await requestCount();
    await service.submit(INPUT, first, '203.0.113.13');
    await service.submit(INPUT, second, '203.0.113.13');
    expect(await requestCount()).toBe(before + 2);
    const [row] = await harness.admin`SELECT count(*)::int AS count FROM private.demo_requests
      WHERE email = ${INPUT.email} AND idempotency_key_hash IN (${demoRequestKeyHash(first)}, ${demoRequestKeyHash(second)})`;
    expect(row.count).toBe(2);
  });

  it('allows five submissions per address in the window and rejects the sixth', async () => {
    const address = '198.51.100.20';
    for (let index = 0; index < 5; index += 1) {
      await expect(
        service.submit(INPUT, nextKey(), address),
      ).resolves.toEqual({ kind: 'created' });
    }
    const error = await service
      .submit(INPUT, nextKey(), address)
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(DemoRequestError);
    expect((error as DemoRequestError).code).toBe('RATE_LIMITED');
    expect((error as DemoRequestError).body.retryAfterSeconds).toBeGreaterThan(0);
  });

  it('serializes concurrent same-key submissions to one created row', async () => {
    const idempotencyKey = nextKey();
    const secondDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/${harness.databaseName}?max=1`,
      }),
    );
    const secondService = new DemoRequestsService(secondDatabase);
    const before = await requestCount();
    try {
      const results = await Promise.all([
        service.submit(INPUT, idempotencyKey, '203.0.113.30'),
        secondService.submit(INPUT, idempotencyKey, '203.0.113.30'),
      ]);
      expect(results.map((entry) => entry.kind).sort()).toEqual([
        'created',
        'replayed',
      ]);
      expect(await requestCount()).toBe(before + 1);
    } finally {
      await secondDatabase.onModuleDestroy();
    }
  });

  it('deletes expired quota counters opportunistically without touching live ones', async () => {
    const expired = 'ip:expired-test';
    const live = 'ip:live-test';
    await harness.admin`INSERT INTO private.demo_request_rate_limits
      (bucket_key, window_started_at, request_count, updated_at)
      VALUES (${expired}, now() - interval '2 days', 1, now()),
             (${live}, now(), 1, now())`;
    await service.submit(INPUT, nextKey(), '203.0.113.40');
    const rows = await harness.admin`SELECT bucket_key FROM private.demo_request_rate_limits
      WHERE bucket_key IN (${expired}, ${live}) ORDER BY bucket_key`;
    expect(rows).toEqual([{ bucket_key: live }]);
  });

  describe('restricted runtime database boundary', () => {
    it('cannot read applicant PII, update, delete or inject a decision', async () => {
      const idempotencyKey = nextKey();
      await service.submit(INPUT, idempotencyKey, '203.0.113.50');
      const keyHash = demoRequestKeyHash(idempotencyKey);

      // Applicant PII is readable through the Platform Admin boundary only. The
      // denial is now row visibility rather than a missing column privilege:
      // runtime may hold the column, but no policy exposes an application row
      // to a non-Admin transaction. The assertion is the strong one: even a
      // transaction that holds the matching receipt digest sees no row.
      const visible = await runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
        return tx`SELECT email, full_name, phone, gym_name FROM private.demo_requests`;
      });
      expect(visible).toEqual([]);

      // A decision cannot be injected either: the update may touch the row, but
      // no policy admits the row to a non-Admin transaction.
      const updated = await runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
        return tx`UPDATE private.demo_requests SET status = 'approved'
          WHERE idempotency_key_hash = ${keyHash} RETURNING status`;
      });
      expect(updated).toEqual([]);

      await expect(
        runtime`DELETE FROM private.demo_requests WHERE idempotency_key_hash = ${keyHash}`,
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime`INSERT INTO private.demo_requests
          (full_name, email, phone, gym_name, status, idempotency_key_hash, request_fingerprint)
          VALUES ('Injected', 'injected@example.ma', '+212612345678', 'Injected', 'approved', ${'a'.repeat(64)}, ${'b'.repeat(64)})`,
      ).rejects.toMatchObject({ code: '42501' });
    });

    it('selects a receipt only for the transaction-local key', async () => {
      const idempotencyKey = nextKey();
      await service.submit(INPUT, idempotencyKey, '203.0.113.51');
      const keyHash = demoRequestKeyHash(idempotencyKey);

      const withoutScope = await runtime`
        SELECT request_fingerprint FROM private.demo_request_receipts
        WHERE idempotency_key_hash = ${keyHash}`;
      expect(withoutScope.length).toBe(0);

      const scoped = await runtime.begin(async (tx) => {
        await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
        return tx`SELECT request_fingerprint FROM private.demo_request_receipts
          WHERE idempotency_key_hash = ${keyHash}`;
      });
      expect(scoped).toEqual([{ request_fingerprint: demoRequestFingerprint(INPUT) }]);
    });

    it('keeps the technical receipt free of applicant fields', async () => {
      const [columns] = await harness.admin`SELECT array_agg(a.attname ORDER BY a.attnum) AS names
        FROM pg_attribute a
        JOIN pg_class c ON c.oid = a.attrelid
        JOIN pg_namespace n ON n.oid = c.relnamespace
        WHERE n.nspname = 'private' AND c.relname = 'demo_request_receipts'
          AND a.attnum > 0 AND NOT a.attisdropped`;
      expect(columns.names).toEqual([
        'idempotency_key_hash',
        'request_fingerprint',
        'created_at',
      ]);
    });

    it('grants no direct access to anon, authenticated or service_role', async () => {
      const rows = await harness.admin`SELECT
        has_table_privilege('anon', 'private.demo_requests', 'SELECT') AS anon_select,
        has_table_privilege('authenticated', 'private.demo_requests', 'SELECT') AS auth_select,
        has_table_privilege('service_role', 'private.demo_requests', 'SELECT') AS service_select,
        has_table_privilege('anon', 'private.demo_requests', 'INSERT') AS anon_insert,
        has_table_privilege('authenticated', 'private.demo_requests', 'INSERT') AS auth_insert,
        has_table_privilege('service_role', 'private.demo_requests', 'INSERT') AS service_insert,
        has_table_privilege('anon', 'private.demo_request_receipts', 'SELECT') AS anon_receipt,
        has_table_privilege('authenticated', 'private.demo_request_receipts', 'SELECT') AS auth_receipt,
        has_table_privilege('service_role', 'private.demo_request_receipts', 'SELECT') AS service_receipt`;
      expect(Object.values(rows[0]).every((value) => value === false)).toBe(true);
    });
  });

  it('applies the global backstop even when the address is rotated', async () => {
    await harness.admin`INSERT INTO private.demo_request_rate_limits
      (bucket_key, window_started_at, request_count, updated_at)
      VALUES ('global', now(), 60, now())
      ON CONFLICT (bucket_key) DO UPDATE
        SET window_started_at = now(), request_count = 60, updated_at = now()`;
    const error = await service
      .submit(INPUT, nextKey(), '203.0.113.60')
      .catch((thrown: unknown) => thrown);
    expect(error).toBeInstanceOf(DemoRequestError);
    expect((error as DemoRequestError).code).toBe('RATE_LIMITED');
  });
});
