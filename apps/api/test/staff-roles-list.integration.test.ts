import { AdminAuditService } from '../src/admin-provisioning/admin-audit.service.js';
import type { INestApplication } from '@nestjs/common';
import { vi } from 'vitest';
import { ConfigService } from '@nestjs/config';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { StaffRolesController } from '../src/staff-roles/staff-roles.controller.js';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { StaffRolesReadService } from '../src/staff-roles/staff-roles-read.service.js';
import { StaffRolesWriteService } from '../src/staff-roles/staff-roles-write.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOwner } = customerFixture;
const api = (token = 'owner', organizationId = atlas) => ({
  get: (path: string) => request(app.getHttpServer()).get(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
});
const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(12),
  platformOnly: id(14),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};

let harness: CustomerPostgresHarness;
let admin: CustomerPostgresHarness['admin'];
let app: INestApplication;

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  const gate = new CredentialGateService(harness.database);
  const module = await Test.createTestingModule({
    controllers: [StaffRolesController],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: harness.database },
      { provide: CredentialGateService, useValue: gate },
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffRolesReadService, useValue: new StaffRolesReadService(RbacRolloutState.disabled(), gate) },
      { provide: StaffRolesWriteService, useValue: new StaffRolesWriteService(harness.database, new AdminAuditService()) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('staff roles list credential parity', () => {
  it('preserves the guarded route response before validating staff roles list input', async () => {
    const issued = new Date(Date.now() - 60_000);
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
        VALUES (${atlasOwner}, 1, 'change_required', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
      const guarded = await api('owner', 'invalid').get('/staff-roles/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/staff-roles?bad=1');
      expect(guarded.status).toBe(403);
      expect(guarded.body).toMatchObject({ code: 'FORBIDDEN' });
      expect(list.status).toBe(guarded.status);
      expect(list.body).toMatchObject({ code: 'FORBIDDEN' });
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it.each(['stale', 'revoked'])('matches the guarded route for %s credentials', async (state) => {
    const issued = new Date(Date.now() - 60_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: atlasOwner,
      issuedAt: Math.floor(issued.getTime() / 1000),
      credentialGeneration: 1,
    });
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at, revoked_at)
        VALUES (${atlasOwner}, 1, ${state === 'stale' ? 'completed' : 'revoked'}, ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${new Date()},
          ${state === 'stale' ? new Date() : null}, ${state === 'revoked' ? new Date() : null})`;
      const guarded = await api().get('/staff-roles/not-a-uuid?bad=1');
      const list = await api().get('/staff-roles?bad=1');
      expect(guarded.status).toBe(state === 'stale' ? 401 : 403);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('admits a fresh credential through the real gate', async () => {
    const issued = new Date(Date.now() - 60_000);
    const cutoff = new Date(Date.now() - 30_000);
    const jwt = vi.spyOn(app.get(SupabaseJwtService), 'verify').mockResolvedValue({
      id: atlasOwner,
      issuedAt: Math.floor(Date.now() / 1000),
      credentialGeneration: 1,
    });
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, completed_at)
        VALUES (${atlasOwner}, 1, 'completed', ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${cutoff}, ${cutoff})`;
      await api().get('/staff-roles').expect(200).expect('Cache-Control', 'private, no-store');
      const guarded = await api('owner', 'invalid').get('/staff-roles/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/staff-roles?bad=1');
      expect(guarded.status).toBe(400);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('fails closed when the gate becomes unavailable before either route', async () => {
    const failure = vi.spyOn(harness.database, 'withIdentity').mockRejectedValue(new Error('gate unavailable'));
    try {
      const guarded = await api().get('/staff-roles/not-a-uuid?bad=1');
      const list = await api().get('/staff-roles?bad=1');
      expect(guarded.status).toBe(503);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      failure.mockRestore();
    }
  });

  it('enforces RLS when credentials are revoked after the gate check and before the data read', async () => {
    const gate = app.get(CredentialGateService);
    const original = gate.withAllowedIdentityRead.bind(gate);
    const issued = new Date();
    const intercept = vi.spyOn(gate, 'withAllowedIdentityRead').mockImplementation(
      (user, work) => original(user, async (tx) => {
        await admin`INSERT INTO private.credential_gates
          (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
          VALUES (${atlasOwner}, 1, 'revoked', ${atlas}, ${issued},
            ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
        return work(tx);
      }),
    );
    try {
      const response = await api().get('/staff-roles');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('retains the credential gate on catalog, detail and mutation routes', async () => {
    const issued = new Date();
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before, revoked_at)
        VALUES (${atlasOwner}, 1, 'revoked', ${atlas}, ${issued},
          ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued}, ${issued})`;
      const list = await api().get('/staff-roles');
      const catalog = await api().get('/staff-roles/permissions');
      const detail = await api().get('/staff-roles/not-a-uuid');
      const mutation = await request(app.getHttpServer()).post('/staff-roles')
        .set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).send({});
      for (const response of [list, catalog, detail, mutation]) {
        expect(response.status).toBe(403);
        expect(response.body).toEqual(list.body);
      }
    } finally {
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('records one transaction and no repeats for the staff roles list request', async () => {
    const settings = readTelemetrySettings({
      GYMTRACK_TELEMETRY_MODE: 'grafana',
      GRAFANA_LOCAL_OTLP_ENDPOINT: 'https://otlp-gateway-prod-eu-west-0.grafana.net/otlp',
      GRAFANA_LOCAL_OTLP_HEADERS: 'Authorization=Basic synthetic',
    });
    if (!settings.enabled) throw new Error('Expected telemetry to be enabled');
    const logs = new InMemoryLogRecordExporter();
    const telemetry = createTelemetry(settings, {
      exporters: {
        log: logs,
        trace: new InMemorySpanExporter(),
        metric: new InMemoryMetricExporter(AggregationTemporality.CUMULATIVE),
      },
      waitUntil: () => {},
    });
    const telemetryDatabase = new DatabaseService(new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${harness!.port}/${harness!.databaseName}?max=1`,
    }));
    const module = await Test.createTestingModule({
      controllers: [StaffRolesController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(telemetryDatabase),
        { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
        { provide: DatabaseService, useValue: telemetryDatabase },
        { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
        StaffRolesReadService,
        { provide: StaffRolesWriteService, useValue: {} },
        PlatformAdminService,
      ],
    }).compile();
    const instrumented = module.createNestApplication();
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    instrumented.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    try {
      await instrumented.init();
      await request(instrumented.getHttpServer()).get('/staff-roles').set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/staff-roles', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });

});
