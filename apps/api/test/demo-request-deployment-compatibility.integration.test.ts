import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import postgres from 'postgres';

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

const MIGRATIONS = fileURLToPath(
  new URL('../../../supabase/migrations/', import.meta.url),
);

let keySequence = 0;
let addressSequence = 0;
function nextKey(): string {
  keySequence += 1;
  return `40000000-0000-4000-8000-${String(keySequence).padStart(12, '0')}`;
}
function nextAddress(): string {
  addressSequence += 1;
  return `198.51.100.${addressSequence}`;
}

describe('the deployed public service against the expanded schema', () => {
  let harness: CustomerPostgresHarness;
  let repaired: DemoRequestsService;

  beforeAll(async () => {
    // 20261019170000 applied, 20261019180000 not yet: the expand step.
    harness = await startCustomerPostgres({ throughVersion: '20261019170000' });
    repaired = new DemoRequestsService(harness.database);
  });

  afterAll(async () => {
    await harness?.close();
  });

  /**
   * The deployed service's own statements.
   *
   * It sets the transaction-local receipt key, inserts the application with
   * `ON CONFLICT (idempotency_key_hash)` and reads the fingerprint back from
   * private.demo_requests.
   */
  async function deployedSubmit(
    idempotencyKey: string,
    fingerprint: string,
  ): Promise<number> {
    const keyHash = demoRequestKeyHash(idempotencyKey);
    return harness.database.db.transaction(async (tx) => {
      await tx.execute(
        `SELECT set_config('gymtrack.demo_request_idempotency_key_hash', '${keyHash}', true)`,
      );
      const inserted = await tx.execute(
        `INSERT INTO private.demo_requests
           (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
         VALUES ('Salma El Amrani', 'salma@example.ma', '+212612345678', 'Atlas Gym',
                 '${keyHash}', '${fingerprint}')
         ON CONFLICT (idempotency_key_hash) DO NOTHING
         RETURNING 1 AS inserted`,
      );
      if (inserted.length > 0) return 1;
      const receipt = await tx.execute(
        `SELECT request_fingerprint FROM private.demo_requests
         WHERE idempotency_key_hash = '${keyHash}'`,
      );
      expect(receipt).toEqual([{ request_fingerprint: fingerprint }]);
      return 0;
    });
  }

  it('still creates an application and still reads its own receipt', async () => {
    const idempotencyKey = nextKey();
    const fingerprint = demoRequestFingerprint(INPUT);
    await expect(deployedSubmit(idempotencyKey, fingerprint)).resolves.toBe(1);
  });

  it('still collapses a same-key retry through the deployed receipt path', async () => {
    const idempotencyKey = nextKey();
    const fingerprint = demoRequestFingerprint(INPUT);
    await expect(deployedSubmit(idempotencyKey, fingerprint)).resolves.toBe(1);
    await expect(deployedSubmit(idempotencyKey, fingerprint)).resolves.toBe(0);
  });

  it('serves the repaired service against the expanded schema', async () => {
    const idempotencyKey = nextKey();
    await expect(
      repaired.submit(INPUT, idempotencyKey, nextAddress()),
    ).resolves.toEqual({ kind: 'created' });
    await expect(
      repaired.submit(INPUT, idempotencyKey, nextAddress()),
    ).resolves.toEqual({ kind: 'replayed' });
    await expect(
      repaired.submit({ ...INPUT, gymName: 'Rif Gym' }, idempotencyKey, nextAddress()),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
  });

  it('records the receipt of an application the deployed service created', async () => {
    const idempotencyKey = nextKey();
    const keyHash = demoRequestKeyHash(idempotencyKey);
    const fingerprint = demoRequestFingerprint(INPUT);
    await deployedSubmit(idempotencyKey, fingerprint);

    // The repaired service finds no receipt, falls back to the application row
    // and writes the missing receipt, so later retries use the receipt surface.
    await expect(
      repaired.submit(INPUT, idempotencyKey, nextAddress()),
    ).resolves.toEqual({ kind: 'replayed' });
    const [receipt] = await harness.admin`SELECT request_fingerprint
      FROM private.demo_request_receipts WHERE idempotency_key_hash = ${keyHash}`;
    expect(receipt.request_fingerprint).toBe(fingerprint);
  });
});

describe('the upgrade from the previously registered GYM-77 schema', () => {
  let harness: CustomerPostgresHarness;

  beforeAll(async () => {
    // The schema as 20261019140000 registered it.
    harness = await startCustomerPostgres({ throughVersion: '20261019140000' });
  });

  afterAll(async () => {
    await harness?.close();
  });

  it('applies the forward correction and reaches the intended schema', async () => {
    const keyHash = 'a'.repeat(64);
    await harness.admin`INSERT INTO private.demo_requests
      (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
      VALUES ('Salma El Amrani', 'salma@example.ma', '+212612345678', 'Atlas Gym',
              ${keyHash}, ${'b'.repeat(64)})`;

    for (const file of [
      '20261019170000_demo_request_receipts.sql',
      '20261019180000_admin_application_review_isolation.sql',
    ]) {
      await harness.admin.unsafe(readFileSync(`${MIGRATIONS}${file}`, 'utf8'));
    }

    // The receipt of the existing application was backfilled.
    const [receipt] = await harness.admin`SELECT request_fingerprint
      FROM private.demo_request_receipts WHERE idempotency_key_hash = ${keyHash}`;
    expect(receipt.request_fingerprint).toBe('b'.repeat(64));

    // The public receipt policy left the applicant table.
    const policies = await harness.admin`SELECT policyname FROM pg_policies
      WHERE schemaname = 'private' AND tablename = 'demo_requests' ORDER BY policyname`;
    expect(policies.map((row) => row.policyname)).toEqual([
      'demo_requests_platform_admin_select',
      'demo_requests_platform_admin_update',
      'demo_requests_public_insert',
    ]);

    // The applicant PII privilege is back, and only the Admin policies expose
    // rows of the applicant table.
    const [grant] = await harness.admin`SELECT has_column_privilege(
      'gymtrack_runtime', 'private.demo_requests', 'email', 'SELECT') AS can_read_email`;
    expect(grant.can_read_email).toBe(true);
  });
});

/**
 * The cutover race (GYM-77).
 *
 * The correcting migration removes the public receipt policy. If a legacy
 * writer commits an applicant row after that migration's backfill but before
 * the policy is gone, the row has no technical receipt, and the repaired
 * service can no longer heal it: it would answer a retry with a service
 * failure.
 *
 * The staged cutover closes the race by holding a writer-blocking lock on the
 * applicant table in the same transaction that installs the migration, so a
 * legacy writer either committed before the backfill snapshot — and is covered
 * by it — or is still blocked when the policy disappears.
 *
 * The test drives that race with two real connections and explicit barriers:
 * the legacy writer holds its insert open, the cutover waits for the writer
 * lock, and the writer is released only while the cutover is provably
 * waiting. No assertion depends on a duration.
 */
describe('the cutover race between a legacy writer and the correcting migration', () => {
  let harness: CustomerPostgresHarness;
  let repaired: DemoRequestsService;
  let runtime: ReturnType<typeof postgres>;
  let cutover: ReturnType<typeof postgres>;
  let port: number;

  beforeAll(async () => {
    // The expanded schema: the receipt relation exists, the legacy receipt
    // policy is still in place and the correcting migration is pending.
    harness = await startCustomerPostgres({ throughVersion: '20261019170000' });
    repaired = new DemoRequestsService(harness.database);
    const [server] = await harness.admin`SELECT inet_server_port() AS port`;
    port = Number(server.port);
    runtime = postgres({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'gymtrack_runtime',
      max: 2,
      onnotice: () => {},
    });
    // The cutover runs on its own connection: it holds the writer lock, so the
    // test needs another connection to observe the wait.
    cutover = postgres({
      host: '127.0.0.1',
      port,
      database: 'postgres',
      user: 'postgres',
      max: 1,
      onnotice: () => {},
    });
  });

  afterAll(async () => {
    await runtime?.end({ timeout: 5 });
    await cutover?.end({ timeout: 5 });
    await harness?.close();
  });

  const correctingMigration = readFileSync(
    `${MIGRATIONS}20261019180000_admin_application_review_isolation.sql`,
    'utf8',
  );

  /** Wait until a relation lock is actually waiting, so the race is real. */
  async function waitForWaitingLock(relation: string): Promise<boolean> {
    for (let attempt = 0; attempt < 200; attempt += 1) {
      const [row] = await harness.admin`SELECT count(*)::int AS waiting FROM pg_locks
        WHERE locktype = 'relation' AND relation = ${relation}::regclass AND NOT granted`;
      if (Number(row.waiting) > 0) return true;
      // quarantine: #109 existing real-time sleep in test
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    return false;
  }

  /**
   * The cutover as the staged procedure performs it: the writer lock is taken
   * in the same transaction that installs the registered migration.
   */
  async function runLockedCutover(): Promise<void> {
    await cutover.unsafe('BEGIN');
    try {
      await cutover.unsafe("SET LOCAL lock_timeout = '20s'");
      await cutover.unsafe('LOCK TABLE private.demo_requests IN ACCESS EXCLUSIVE MODE');
      await cutover.unsafe(correctingMigration);
    } finally {
      await cutover.unsafe('COMMIT').catch(() => undefined);
    }
  }

  it('gives the legacy row a receipt, keeps the retry contract and hides the PII', async () => {
    const idempotencyKey = nextKey();
    const keyHash = demoRequestKeyHash(idempotencyKey);
    const fingerprint = demoRequestFingerprint(INPUT);

    // The legacy writer inserts its applicant row and holds the transaction
    // open, exactly at the point where the cutover used to miss it.
    let releaseLegacy = () => {};
    const legacyMayCommit = new Promise<void>((resolve) => {
      releaseLegacy = resolve;
    });
    let markLegacyInserted = () => {};
    const legacyInserted = new Promise<void>((resolve) => {
      markLegacyInserted = resolve;
    });
    const legacy = runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
      await tx`INSERT INTO private.demo_requests
        (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
        VALUES ('Salma El Amrani', 'salma@example.ma', '+212612345678', 'Atlas Gym',
                ${keyHash}, ${fingerprint})`;
      markLegacyInserted();
      await legacyMayCommit;
    });

    await legacyInserted;
    const cutover = runLockedCutover();
    // The cutover is blocked on the writer lock while the legacy transaction
    // is open: the row cannot commit until the lock is released.
    expect(await waitForWaitingLock('private.demo_requests')).toBe(true);

    // The legacy writer commits into the cutover's backfill window.
    releaseLegacy();
    await legacy;
    await cutover;

    // The row the legacy writer committed has its technical receipt.
    const [receipt] = await harness.admin`SELECT request_fingerprint
      FROM private.demo_request_receipts WHERE idempotency_key_hash = ${keyHash}`;
    expect(receipt.request_fingerprint).toBe(fingerprint);

    // The repaired service answers the same key the documented way.
    await expect(
      repaired.submit(INPUT, idempotencyKey, nextAddress()),
    ).resolves.toEqual({ kind: 'replayed' });
    await expect(
      repaired.submit({ ...INPUT, gymName: 'Rif Gym' }, idempotencyKey, nextAddress()),
    ).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });

    // The applicant PII stays behind the Platform Admin boundary.
    const visible = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
      return tx`SELECT email, full_name FROM private.demo_requests`;
    });
    expect(visible).toEqual([]);
  });

  it('shows what the race did without the writer lock', async () => {
    const idempotencyKey = nextKey();
    const keyHash = demoRequestKeyHash(idempotencyKey);
    const fingerprint = demoRequestFingerprint(INPUT);

    // The same race without the writer lock: the backfill snapshot is taken
    // while the legacy transaction is still open, so the legacy row is missed.
    let releaseLegacy = () => {};
    const legacyMayCommit = new Promise<void>((resolve) => {
      releaseLegacy = resolve;
    });
    const legacy = runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
      await tx`INSERT INTO private.demo_requests
        (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
        VALUES ('Salma El Amrani', 'salma@example.ma', '+212612345678', 'Atlas Gym',
                ${keyHash}, ${fingerprint})`;
      await legacyMayCommit;
    });

    await harness.admin`INSERT INTO private.demo_request_receipts
      (idempotency_key_hash, request_fingerprint)
      SELECT idempotency_key_hash, request_fingerprint FROM private.demo_requests
      ON CONFLICT (idempotency_key_hash) DO NOTHING`;
    releaseLegacy();
    await legacy;

    const [receipt] = await harness.admin`SELECT request_fingerprint
      FROM private.demo_request_receipts WHERE idempotency_key_hash = ${keyHash}`;
    expect(receipt).toBeUndefined();
  });
});
