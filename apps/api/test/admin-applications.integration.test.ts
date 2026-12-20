import { ConfigService } from '@nestjs/config';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace-node';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { AdminApplicationsController } from '../src/admin-applications/admin-applications.controller.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { PlatformAdminGuard } from '../src/platform-admin/platform-admin.guard.js';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { CredentialGateService } from '../src/auth/credential-gate.service.js';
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

  beforeAll(async () => {
    harness = await startCustomerPostgres({ isolation: 'template', observer: true });
    demoRequests = new DemoRequestsService(harness.database);
    service = new AdminApplicationsService(
      harness.database,
      new PlatformAdminService(),
      new AdminAuditService(),
      new CredentialGateService(harness.database),
    );
    runtime = postgres({
      host: '127.0.0.1',
      port: harness.port,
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

  it('compares credential revocation after the gate in the original and candidate paths', async () => {
    const user = { id: customerFixture.platformOnly };
    const gate = new CredentialGateService(harness.database);
    const issued = new Date();
    const revoke = async () => {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
        VALUES (${user.id}, 1, 'revoked', ${customerFixture.atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
    };
    const applicationId = await createApplication();
    try {
      expect((await gate.evaluate(user)).kind).toBe('allow');
      await revoke();
      const original = await service.get({ id: user.id }, applicationId);
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
      const originalRead = gate.withAllowedIdentityRead.bind(gate);
      const intercept = vi.spyOn(gate, 'withAllowedIdentityRead').mockImplementation(
        (identity, work) => originalRead(identity, async (tx) => {
          await revoke();
          return work(tx);
        }),
      );
      try {
        const candidate = new AdminApplicationsService(harness.database, new PlatformAdminService(), new AdminAuditService(), gate);
        expect(original.id).toBe(applicationId);
        await expect(candidate.list(user, { status: 'pending' })).rejects.toMatchObject({ status: 403 });
      } finally {
        intercept.mockRestore();
      }
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    }
  });

  it('denies credentials revoked before the gate', async () => {
    const user = { id: customerFixture.platformOnly };
    const issued = new Date();
    try {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
        VALUES (${user.id}, 1, 'revoked', ${customerFixture.atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
      const gate = new CredentialGateService(harness.database);
      expect(await gate.evaluate(user)).toMatchObject({ kind: 'deny', status: 403 });
      await expect(service.list(user, {})).rejects.toMatchObject({ status: 403 });
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    }
  });

  it('preserves stale credential denial before list validation', async () => {
    const issued = new Date(Date.now() - 60_000);
    const cutoff = new Date(Date.now() - 30_000);
    const user = { id: customerFixture.platformOnly, credentialGeneration: 1, issuedAt: Math.floor(issued.getTime() / 1000) };
    try {
      await harness.admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
        VALUES (${user.id}, 1, 'completed', ${customerFixture.atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${cutoff}, ${cutoff})`;
      const gate = new CredentialGateService(harness.database);
      expect(await gate.evaluate(user)).toMatchObject({ kind: 'deny', status: 401 });
      await expect(service.list(user, { status: 'invalid' })).rejects.toMatchObject({ status: 401 });
      await expect(service.list({ ...user, issuedAt: Math.floor(Date.now() / 1000) }, {})).resolves.toHaveProperty('applications');
    } finally {
      await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${user.id}`;
    }
  });

  it('denies platform-admin revocation between eligibility checks', async () => {
    const user = { id: customerFixture.platformOnly };
    const platformAdmins = new PlatformAdminService();
    expect(await harness.database.withIdentity(user.id, (tx) => platformAdmins.isEligible(tx, user.id))).toBe(true);
    await harness.admin`UPDATE private.platform_admins SET revoked_at = now() WHERE auth_user_id = ${user.id}`;
    try {
      await expect(service.get({ id: user.id }, '00000000-0000-4000-8000-000000000000')).rejects.toMatchObject({ status: 403 });
    } finally {
      await harness.admin`UPDATE private.platform_admins SET revoked_at = NULL WHERE auth_user_id = ${user.id}`;
    }
    const original = platformAdmins.isEligible.bind(platformAdmins);
    let checks = 0;
    const intercept = vi.spyOn(platformAdmins, 'isEligible').mockImplementation(async (tx, id) => {
      const eligible = await original(tx, id);
      if (++checks === 1) {
        await harness.admin`UPDATE private.platform_admins SET revoked_at = now() WHERE auth_user_id = ${user.id}`;
      }
      return eligible;
    });
    const candidate = new AdminApplicationsService(harness.database, platformAdmins, new AdminAuditService(), new CredentialGateService(harness.database));
    try {
      await expect(candidate.list(user, {})).rejects.toMatchObject({ status: 403 });
      expect(checks).toBe(2);
    } finally {
      intercept.mockRestore();
      await harness.admin`UPDATE private.platform_admins SET revoked_at = NULL WHERE auth_user_id = ${user.id}`;
    }
  });

  it('enforces list authorization and validation through the HTTP boundary', async () => {
    const httpDatabase = new DatabaseService(new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
    }));
    const module = await Test.createTestingModule({
      controllers: [AdminApplicationsController],
      providers: [
        SupabaseJwtGuard, PlatformAdminGuard, PlatformAdminService, AdminAuditService,
        { provide: DatabaseService, useValue: httpDatabase },
        { provide: CredentialGateService, useValue: new CredentialGateService(httpDatabase) },
        { provide: SupabaseJwtService, useValue: { verify: async (token: string) => ({ id: token === 'admin' ? customerFixture.platformOnly : customerFixture.atlasOwner }) } },
        AdminApplicationsService,
      ],
    }).compile();
    const app = module.createNestApplication();
    const settings = readTelemetrySettings({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic',
    });
    if (!settings.enabled) throw new Error('Expected telemetry to be enabled');
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(settings, {
      exporters: { log: logs, trace: new InMemorySpanExporter(), metric: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE) },
      waitUntil: () => {},
    });
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    app.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    await app.init();
    try {
      const unauthenticated = await request(app.getHttpServer()).get('/admin/applications').expect(401);
      expect(unauthenticated.headers['cache-control']).toBeUndefined();
      await request(app.getHttpServer()).get('/admin/applications?status=archived').set('Authorization', 'Bearer owner').expect(403).expect('Cache-Control', 'private, no-store');
      for (const query of ['status=archived', 'limit=0', 'limit=101', 'limit=1.5', 'offset=-1']) {
        await request(app.getHttpServer()).get(`/admin/applications?${query}`).set('Authorization', 'Bearer admin').expect(400).expect('Cache-Control', 'private, no-store');
      }
      const denied = await request(app.getHttpServer()).get('/admin/applications?status=archived').set('Authorization', 'Bearer owner');
      const detail = await request(app.getHttpServer()).get('/admin/applications/not-a-uuid').set('Authorization', 'Bearer owner');
      const reject = await request(app.getHttpServer()).post('/admin/applications/not-a-uuid/reject').set('Authorization', 'Bearer owner').send({});
      expect(detail.status).toBe(denied.status);
      expect(reject.status).toBe(denied.status);
      expect(detail.body).toEqual(denied.body);
      expect(reject.body).toEqual(denied.body);
      expect(detail.headers['cache-control']).toBeUndefined();
      expect(reject.headers['cache-control']).toBeUndefined();
      expect(denied.headers['cache-control']).toBe('private, no-store');
      const issued = new Date();
      try {
        await harness.admin`INSERT INTO private.credential_gates
          (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
          VALUES (${customerFixture.platformOnly}, 1, 'revoked', ${customerFixture.atlas}, ${issued},
            ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
        const listDenied = await request(app.getHttpServer()).get('/admin/applications?status=invalid').set('Authorization', 'Bearer admin');
        const detailDenied = await request(app.getHttpServer()).get('/admin/applications/not-a-uuid').set('Authorization', 'Bearer admin');
        expect(listDenied.status).toBe(403);
        expect(listDenied.body).toEqual(detailDenied.body);
        expect(listDenied.headers['cache-control']).toBe('private, no-store');
        expect(detailDenied.headers['cache-control']).toBeUndefined();
      } finally {
        await harness.admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${customerFixture.platformOnly}`;
      }
      const failure = vi.spyOn(httpDatabase, 'withIdentity').mockRejectedValueOnce(new Error('gate unavailable'));
      try {
        const unavailable = await request(app.getHttpServer()).get('/admin/applications').set('Authorization', 'Bearer admin').expect(503);
        expect(unavailable.body.code).toBe('CREDENTIAL_STATUS_UNAVAILABLE');
        expect(unavailable.headers['cache-control']).toBe('private, no-store');
      } finally {
        failure.mockRestore();
      }
      await request(app.getHttpServer()).get('/admin/applications?status=pending').set('Authorization', 'Bearer admin').expect(200).expect('Cache-Control', 'private, no-store');
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/admin/applications', status_class: '2xx', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await app.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });

  it('lists the queue with explicit fields, a total and a deterministic order', async () => {
    const first = await createApplication();
    const second = await createApplication();

    const page = await service.list({ id: customerFixture.platformOnly }, { status: 'pending', limit: '25', offset: '0' });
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

  it('filters pending, rejected and all applications consistently', async () => {
    const pendingId = await createApplication();
    const rejectedId = await createApplication();
    const user = { id: customerFixture.platformOnly };
    await service.reject({ id: user.id }, rejectedId, 0);
    const pending = await service.list(user, { status: 'pending' });
    const rejected = await service.list(user, { status: 'rejected' });
    const all = await service.list(user, { status: 'all' });
    expect(pending.applications.map((row) => row.id)).toContain(pendingId);
    expect(pending.applications.map((row) => row.id)).not.toContain(rejectedId);
    expect(rejected.applications.map((row) => row.id)).toContain(rejectedId);
    expect(rejected.applications.map((row) => row.id)).not.toContain(pendingId);
    expect(all.total).toBeGreaterThanOrEqual(2);
  });

  it('reads one application for a verified Platform Admin', async () => {
    const id = await createApplication();
    const application = await service.get({ id: customerFixture.platformOnly }, id);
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
      service.get({ id: customerFixture.platformOnly }, '00000000-0000-4000-8000-00000000dead'),
    ).rejects.toMatchObject({ status: 404 });
  });

  it('denies a caller without current Platform Admin eligibility', async () => {
    const id = await createApplication();
    for (const actor of [customerFixture.atlasOwner, customerFixture.atlasManager]) {
      await expect(service.list({ id: actor }, { status: 'pending', limit: '25', offset: '0' })).rejects.toMatchObject({
        status: 403,
      });
      await expect(service.get({ id: actor }, id)).rejects.toMatchObject({ status: 403 });
      await expect(service.reject({ id: actor }, id, 0)).rejects.toMatchObject({ status: 403 });
    }
  });

  it('denies a Platform Admin whose eligibility was revoked, with an unchanged token', async () => {
    const revoked = '00000000-0000-4000-8000-00000000f00d';
    await harness.admin`INSERT INTO auth.users VALUES (${revoked})`;
    await harness.admin`INSERT INTO private.platform_admins(auth_user_id, revoked_at)
      VALUES (${revoked}, now())`;
    const id = await createApplication();
    await expect(service.list({ id: revoked }, { status: 'pending', limit: '25', offset: '0' })).rejects.toMatchObject({
      status: 403,
    });
    await expect(service.reject({ id: revoked }, id, 0)).rejects.toMatchObject({ status: 403 });
    const [row] = await harness.admin`SELECT status FROM private.demo_requests WHERE id = ${id}`;
    expect(row.status).toBe('pending');
  });

  it('rejects a pending application once, with the actor, the version and one audit event', async () => {
    const id = await createApplication();
    const before = await auditEvents(id);
    const decided = await service.reject({ id: customerFixture.platformOnly }, id, 0);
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
    await service.reject({ id: customerFixture.platformOnly }, id, 0);
    const after = await auditEvents(id);
    await expect(service.reject({ id: customerFixture.platformOnly }, id, 0)).rejects.toMatchObject({
      status: 409,
    });
    await expect(service.reject({ id: customerFixture.platformOnly }, id, 1)).rejects.toMatchObject({
      status: 409,
    });
    expect(await auditEvents(id)).toBe(after);
  });

  it('refuses a stale decision version', async () => {
    const id = await createApplication();
    await expect(service.reject({ id: customerFixture.platformOnly }, id, 3)).rejects.toMatchObject({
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
        DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness.port}/${harness.databaseName}?max=1`,
      }),
    );
    const secondService = new AdminApplicationsService(
      secondDatabase,
      new PlatformAdminService(),
      new AdminAuditService(),
      new CredentialGateService(secondDatabase),
    );
    try {
      const results = await Promise.allSettled([
        service.reject({ id: customerFixture.platformOnly }, id, 0),
        secondService.reject({ id: second }, id, 0),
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
      await expect(service.reject({ id: customerFixture.platformOnly }, id, 0)).rejects.toThrow();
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
    const first = await service.list({ id: customerFixture.platformOnly }, { status: 'pending', limit: '25', offset: '0' });
    const second = await service.list({ id: customerFixture.platformOnly }, { status: 'pending', limit: '25', offset: '25' });
    const third = await service.list({ id: customerFixture.platformOnly }, { status: 'pending', limit: '25', offset: '50' });
    expect(first.total).toBeGreaterThanOrEqual(60);
    expect(first.applications).toHaveLength(25);
    expect(second.applications).toHaveLength(25);
    expect(third.applications.length).toBeGreaterThan(0);
    const seen = [...first.applications, ...second.applications, ...third.applications].map(
      (application) => application.id,
    );
    expect(new Set(seen).size).toBe(seen.length);
    // The same query twice returns the same rows in the same order.
    const again = await service.list({ id: customerFixture.platformOnly }, { status: 'pending', limit: '25', offset: '0' });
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
