import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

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
