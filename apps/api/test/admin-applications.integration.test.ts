import { ConfigService } from '@nestjs/config';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';

import { AdminApplicationsService } from '../src/admin-applications/admin-applications.service.js';
import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { DemoRequestsService } from '../src/demo-requests/demo-requests.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import { demoRequestKeyHash } from '../src/demo-requests/demo-requests.validation.js';
import {
  customerFixture,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const INPUT = {
  fullName: 'Salma El Amrani',
  email: 'salma@example.ma',
  phone: '+212612345678',
  gymName: 'Atlas Gym',
};

let keySequence = 0;
let addressSequence = 0;
function nextKey(): string {
  keySequence += 1;
  return `30000000-0000-4000-8000-${String(keySequence).padStart(12, '0')}`;
}

/** A fresh client address per submission: the public quota is per address. */
function nextAddress(): string {
  addressSequence += 1;
  return `203.0.113.${addressSequence}`;
}

describe('Platform Admin application review against real PostgreSQL', () => {
  let harness: CustomerPostgresHarness;
  let service: AdminApplicationsService;
  let demoRequests: DemoRequestsService;
  let runtime: ReturnType<typeof postgres>;
  let port: number;

  beforeAll(async () => {
    harness = await startCustomerPostgres({ observer: true });
    demoRequests = new DemoRequestsService(harness.database);
    service = new AdminApplicationsService(
      harness.database,
      new PlatformAdminService(),
      new AdminAuditService(),
    );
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

  async function createApplication(): Promise<string> {
    const idempotencyKey = nextKey();
    await demoRequests.submit(INPUT, idempotencyKey, nextAddress());
    const [row] = await harness.admin`SELECT id FROM private.demo_requests
      WHERE idempotency_key_hash = ${demoRequestKeyHash(idempotencyKey)}`;
    return String(row.id);
  }

  /** A pending application written straight to the table, for bulk fixtures. */
  async function createApplications(count: number): Promise<string[]> {
    const ids: string[] = [];
    for (let index = 0; index < count; index += 1) {
      const keyHash = `${index.toString(16).padStart(4, '0')}${'c'.repeat(60)}`;
      const fingerprint = `${index.toString(16).padStart(4, '0')}${'d'.repeat(60)}`;
      const [row] = await harness.admin`INSERT INTO private.demo_requests
        (full_name, email, phone, gym_name, idempotency_key_hash, request_fingerprint)
        VALUES (${`Bulk ${index}`}, ${`bulk${index}@example.ma`}, ${'+212612345678'},
                ${'Bulk Gym'}, ${keyHash}, ${fingerprint})
        RETURNING id`;
      ids.push(String(row.id));
    }
    return ids;
  }

  async function auditEvents(resourceId: string): Promise<number> {
    const [row] = await harness.admin`SELECT count(*)::int AS count
      FROM private.audit_events
      WHERE resource_type = 'demo_request' AND resource_id = ${resourceId}`;
    return Number(row.count);
  }

  it('lists the queue with explicit fields, a total and a deterministic order', async () => {
    const first = await createApplication();
    const second = await createApplication();

    const page = await service.list(customerFixture.platformOnly, 'pending', 25, 0);
    expect(page.total).toBeGreaterThanOrEqual(2);
    const ids = page.applications.map((application) => application.id);
    expect(ids).toContain(first);
    expect(ids).toContain(second);
    for (const application of page.applications) {
      expect(Object.keys(application).sort()).toEqual([
        'decidedAt',
        'decidedByAuthUserId',
        'decisionVersion',
        'email',
        'fullName',
        'gymName',
        'id',
        'phone',
        'status',
        'submittedAt',
        'updatedAt',
      ]);
      // The technical receipt columns are never part of an Admin answer.
      expect(JSON.stringify(application)).not.toContain('idempotency');
      expect(JSON.stringify(application)).not.toContain('fingerprint');
    }
  });

  it('reads one application for a verified Platform Admin', async () => {
    const id = await createApplication();
    const application = await service.get(customerFixture.platformOnly, id);
    expect(application).toMatchObject({
      id,
      fullName: INPUT.fullName,
      email: INPUT.email,
      phone: INPUT.phone,
      gymName: INPUT.gymName,
      status: 'pending',
      decisionVersion: 0,
      decidedAt: null,
      decidedByAuthUserId: null,
    });
  });

  it('answers 404 for an application that does not exist', async () => {
    await expect(
      service.get(customerFixture.platformOnly, '00000000-0000-4000-8000-00000000dead'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('denies a caller without current Platform Admin eligibility', async () => {
    const id = await createApplication();
    for (const actor of [customerFixture.atlasOwner, customerFixture.atlasManager]) {
      await expect(service.list(actor, 'pending', 25, 0)).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.get(actor, id)).rejects.toMatchObject({ status: 403 });
      await expect(service.reject(actor, id, 0)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('denies a Platform Admin whose eligibility was revoked, with an unchanged token', async () => {
    const revoked = '00000000-0000-4000-8000-00000000f00d';
    await harness.admin`INSERT INTO auth.users VALUES (${revoked})`;
    await harness.admin`INSERT INTO private.platform_admins(auth_user_id, revoked_at)
      VALUES (${revoked}, now())`;
    const id = await createApplication();
    await expect(service.list(revoked, 'pending', 25, 0)).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.reject(revoked, id, 0)).rejects.toMatchObject({ status: 403 });
    const [row] = await harness.admin`SELECT status FROM private.demo_requests WHERE id = ${id}`;
    expect(row.status).toBe('pending');
  });

  it('rejects a pending application once, with the actor, the version and one audit event', async () => {
    const id = await createApplication();
    const before = await auditEvents(id);
    const decided = await service.reject(customerFixture.platformOnly, id, 0);
    expect(decided).toMatchObject({
      id,
      status: 'rejected',
      decisionVersion: 1,
      decidedByAuthUserId: customerFixture.platformOnly,
    });
    expect(decided.decidedAt).toBeInstanceOf(Date);
    expect(await auditEvents(id)).toBe(before + 1);
  });

  it('refuses a repeat rejection and writes no second audit event', async () => {
    const id = await createApplication();
    await service.reject(customerFixture.platformOnly, id, 0);
    const after = await auditEvents(id);
    await expect(service.reject(customerFixture.platformOnly, id, 0)).rejects.toMatchObject({
      status: 409,
    });
    await expect(service.reject(customerFixture.platformOnly, id, 1)).rejects.toMatchObject({
      status: 409,
    });
    expect(await auditEvents(id)).toBe(after);
  });

  it('refuses a stale decision version', async () => {
    const id = await createApplication();
    await expect(service.reject(customerFixture.platformOnly, id, 3)).rejects.toMatchObject({
      status: 409,
    });
    const [row] = await harness.admin`SELECT status, decision_version FROM private.demo_requests
      WHERE id = ${id}`;
    expect(row.status).toBe('pending');
    expect(row.decision_version).toBe(0);
  });

  it('gives exactly one winner when two Admins decide the same application', async () => {
    const id = await createApplication();
    const second = '00000000-0000-4000-8000-00000000beef';
    await harness.admin`INSERT INTO auth.users VALUES (${second})`;
    await harness.admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${second})`;

    const secondDatabase = new DatabaseService(
      new ConfigService({
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/${harness.databaseName}?max=1`,
      }),
    );
    const secondService = new AdminApplicationsService(
      secondDatabase,
      new PlatformAdminService(),
      new AdminAuditService(),
    );
    try {
      const results = await Promise.allSettled([
        service.reject(customerFixture.platformOnly, id, 0),
        secondService.reject(second, id, 0),
      ]);
      const fulfilled = results.filter((result) => result.status === 'fulfilled');
      const rejected = results.filter((result) => result.status === 'rejected');
      expect(fulfilled).toHaveLength(1);
      expect(rejected).toHaveLength(1);
      expect((rejected[0] as PromiseRejectedResult).reason).toMatchObject({ status: 409 });
      const [row] = await harness.admin`SELECT status, decision_version FROM private.demo_requests
        WHERE id = ${id}`;
      expect(row.status).toBe('rejected');
      expect(row.decision_version).toBe(1);
      expect(await auditEvents(id)).toBe(1);
    } finally {
      await secondDatabase.onModuleDestroy();
    }
  });

  it('rolls the decision back when the audit event cannot be written', async () => {
    const id = await createApplication();
    await harness.admin`REVOKE INSERT ON private.audit_events FROM gymtrack_runtime`;
    try {
      await expect(service.reject(customerFixture.platformOnly, id, 0)).rejects.toThrow();
      const [row] = await harness.admin`SELECT status, decision_version, decided_at
        FROM private.demo_requests WHERE id = ${id}`;
      expect(row.status).toBe('pending');
      expect(row.decision_version).toBe(0);
      expect(row.decided_at).toBeNull();
      expect(await auditEvents(id)).toBe(0);
    } finally {
      await harness.admin`GRANT INSERT ON private.audit_events TO gymtrack_runtime`;
    }
  });

  it('pages through more than fifty applications with a stable order', async () => {
    await createApplications(60);
    const first = await service.list(customerFixture.platformOnly, 'pending', 25, 0);
    const second = await service.list(customerFixture.platformOnly, 'pending', 25, 25);
    const third = await service.list(customerFixture.platformOnly, 'pending', 25, 50);
    expect(first.total).toBeGreaterThanOrEqual(60);
    expect(first.applications).toHaveLength(25);
    expect(second.applications).toHaveLength(25);
    expect(third.applications.length).toBeGreaterThan(0);
    const seen = [...first.applications, ...second.applications, ...third.applications].map(
      (application) => application.id,
    );
    expect(new Set(seen).size).toBe(seen.length);
    // The same query twice returns the same rows in the same order.
    const again = await service.list(customerFixture.platformOnly, 'pending', 25, 0);
    expect(again.applications.map((application) => application.id)).toEqual(
      first.applications.map((application) => application.id),
    );
  });

  it('never exposes applicant PII to a non-Admin runtime transaction, even with the receipt digest', async () => {
    const idempotencyKey = nextKey();
    await demoRequests.submit(INPUT, idempotencyKey, nextAddress());
    const keyHash = demoRequestKeyHash(idempotencyKey);

    // The digest alone is not enough: a runtime transaction that sets the
    // transaction-local receipt key still sees no application row.
    const rows = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
      return tx`SELECT email, full_name, phone, gym_name FROM private.demo_requests`;
    });
    expect(rows).toEqual([]);

    // The receipt relation holds digests only.
    const receipt = await runtime.begin(async (tx) => {
      await tx`SELECT set_config('gymtrack.demo_request_idempotency_key_hash', ${keyHash}, true)`;
      return tx`SELECT idempotency_key_hash, request_fingerprint FROM private.demo_request_receipts`;
    });
    expect(receipt).toHaveLength(1);
    expect(Object.keys(receipt[0]).sort()).toEqual([
      'idempotency_key_hash',
      'request_fingerprint',
    ]);
  });

  it('creates no Auth, organization or staff side effect', async () => {
    const before = await harness.admin`SELECT
      (SELECT count(*)::int FROM auth.users) AS auth_users,
      (SELECT count(*)::int FROM app.organizations) AS organizations,
      (SELECT count(*)::int FROM app.staff_memberships) AS staff`;
    await createApplication();
    const after = await harness.admin`SELECT
      (SELECT count(*)::int FROM auth.users) AS auth_users,
      (SELECT count(*)::int FROM app.organizations) AS organizations,
      (SELECT count(*)::int FROM app.staff_memberships) AS staff`;
    expect(after).toEqual(before);
  });
});
