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
import { StaffController } from '../src/staff/staff.controller.js';
import { StaffReadService } from '../src/staff/staff-read.service.js';
import { StaffWriteService } from '../src/staff/staff-write.service.js';
import { PlatformAdminService } from '../src/platform-admin/platform-admin.service.js';
import {
  customerFixture,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, rif, atlasOwner } = customerFixture;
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
    controllers: [StaffController],
    providers: [
      SupabaseJwtGuard,
      PlatformAdminService,
      { provide: DatabaseService, useValue: harness.database },
      { provide: CredentialGateService, useValue: gate },
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: StaffReadService, useValue: new StaffReadService(harness.database, gate) },
      { provide: StaffWriteService, useValue: new StaffWriteService(harness.database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('staff directory authUserId filter', () => {
  it('preserves the guarded route response before validating staff list input', async () => {
    const issued = new Date(Date.now() - 60_000);
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
        VALUES (${atlasOwner}, 1, 'change_required', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
      const guarded = await api('owner', 'invalid').get('/staff/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/staff?bad=1');
      expect(guarded.status).toBe(403);
      expect(list.status).toBe(guarded.status);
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
      const guarded = await api().get('/staff/not-a-uuid?bad=1');
      const list = await api().get('/staff?bad=1');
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
      await api().get('/staff').expect(200).expect('Cache-Control', 'private, no-store');
      const guarded = await api('owner', 'invalid').get('/staff/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/staff?bad=1');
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
      const guarded = await api().get('/staff/not-a-uuid?bad=1');
      const list = await api().get('/staff?bad=1');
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
      const response = await api().get('/staff');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('records one transaction and no repeats for the staff list request', async () => {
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
      controllers: [StaffController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(telemetryDatabase),
        { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
        { provide: DatabaseService, useValue: telemetryDatabase },
        StaffReadService,
        { provide: StaffWriteService, useValue: new StaffWriteService(telemetryDatabase) },
        PlatformAdminService,
      ],
    }).compile();
    const instrumented = module.createNestApplication();
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    instrumented.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    try {
      await instrumented.init();
      await request(instrumented.getHttpServer()).get('/staff').set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/staff', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });



  it('finds the organization owner by role within the authorized directory', async () => {
    const response = await api().get('/staff?q=Owner').expect(200);
    expect(response.body.items).toEqual(expect.arrayContaining([
      expect.objectContaining({ authUserId: atlasOwner, role: 'owner' }),
    ]));
    await api('manager').get('/staff?q=Owner').expect(403);
    await api('owner', rif).get('/staff?q=Owner').expect(403);
  });

  it('finds the owner, and only the owner, by the French word of the Caisse screen', async () => {
    for (const word of ['Propriétaire', 'propriét']) {
      const path = '/staff?q=' + encodeURIComponent(word);
      const { body } = await api().get(path).expect(200);
      expect(body.items.map(({ role }: { role: string }) => role), word).toEqual(['owner']);
      await api('manager').get(path).expect(403);
    }
  });

  it('returns only the matching staff member for an owner', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items.map((item: { authUserId: string }) => item.authUserId)).toEqual([id(12)]);
    expect(response.body.hasMore).toBe(false);
  });

  it('filters the first non-empty label or UUID before paging, including revoked staff', async () => {
    await admin`UPDATE app.staff_memberships SET
      display_name = CASE WHEN auth_user_id = ${id(15)} THEN ${'\t\u00a0'} ELSE 'Desk%_!' END,
      contact_email = CASE WHEN auth_user_id = ${id(15)} THEN 'desk%_!@example.test' ELSE 'hidden@example.test' END
      WHERE organization_id = ${atlas} AND auth_user_id IN (${id(12)}, ${id(15)})`;
    try {
      const unfiltered = await api().get('/staff?limit=1').expect(200);
      expect(unfiltered.body.items[0].authUserId).not.toBe(id(12));
      const search = '/staff?limit=1&q=' + encodeURIComponent('EsK%_!');
      const first = await api().get(search).expect(200);
      expect(first.body.items).toMatchObject([{ authUserId: id(12) }]);
      expect(first.body.hasMore).toBe(true);
      const second = await api().get(search + '&offset=1').expect(200);
      expect(second.body.items).toMatchObject([{ authUserId: id(15), status: 'deactivated' }]);
      expect(second.body.hasMore).toBe(false);
      for (const query of ['hidden@example.test', 'desk%x!', 'deskx_!', 'desk%_']) {
        const response = await api().get('/staff').query({ q: query }).expect(200);
        expect(response.body.items).toHaveLength(query === 'desk%_' ? 2 : 0);
      }
      const byId = await api().get('/staff').query({ q: id(12) }).expect(200);
      expect(byId.body.items).toMatchObject([{ authUserId: id(12) }]);
      await api('manager').get(search).expect(403);
      await api('owner', rif).get(search).expect(403);
    } finally {
      await admin`UPDATE app.staff_memberships SET display_name = NULL, contact_email = NULL
        WHERE organization_id = ${atlas} AND auth_user_id IN (${id(12)}, ${id(15)})`;
    }
  });

  it('leaves only the Owner out on request, before paging, and keeps the default directory', async () => {
    const roleId = id(9637);
    type Row = { id: string; role: string | null; status: string };
    const list = async (query: string) => (await api().get('/staff?' + query).expect(200)).body as { items: Row[]; hasMore: boolean };
    await admin`INSERT INTO app.staff_roles(id, organization_id, name, catalog_version) VALUES (${roleId}, ${atlas}, 'Exclude Owner Role', 1)`;
    await admin`UPDATE app.staff_memberships SET role = NULL, custom_role_id = ${roleId}
      WHERE organization_id = ${atlas} AND auth_user_id = ${id(12)}`;
    try {
      const everyone = await list('limit=100');
      expect(everyone.items.some(({ role }) => role === 'owner')).toBe(true);
      expect(await list('limit=100&excludeOwner=false')).toEqual({ ...everyone });
      const team = everyone.items.filter(({ role }) => role !== 'owner');
      expect(team.some(({ role }) => role === null)).toBe(true);
      expect(team.some(({ status }) => status === 'deactivated')).toBe(true);

      const fullPage = await list(`limit=${team.length}&excludeOwner=true`);
      expect(fullPage.items).toEqual(team);
      expect(fullPage.hasMore).toBe(false);
      expect((await list(`limit=${team.length}`)).hasMore).toBe(true);
      const second = await list('limit=1&offset=1&excludeOwner=true');
      expect(second.items).toEqual(team.slice(1, 2));
      const working = team.filter(({ status }) => status === 'active');
      expect(working.length).toBeGreaterThan(0);
      expect(await list(`limit=${working.length}&excludeOwner=true&activeOnly=true`))
        .toMatchObject({ items: working, hasMore: false });
      expect((await list('limit=100&activeOnly=false')).items).toEqual(everyone.items);

      await api('manager').get('/staff?excludeOwner=true').expect(403);
      await api('owner', rif).get('/staff?excludeOwner=true').expect(403);
      await api().get('/staff?excludeOwner=yes').expect(400);
      await api('manager').get('/staff?activeOnly=true').expect(403);
      await api().get('/staff?activeOnly=yes').expect(400);
    } finally {
      await admin`UPDATE app.staff_memberships SET role = 'manager', custom_role_id = NULL
        WHERE organization_id = ${atlas} AND auth_user_id = ${id(12)}`;
      await admin`DELETE FROM app.staff_roles WHERE id = ${roleId}`;
    }
  });

  it.each(['q=' + 'x'.repeat(101), 'q=%00', 'q=desk&q=staff'])('rejects invalid search input %s', async (query) => {
    await api().get('/staff?' + query).expect(400);
  });

  it('returns an empty page for a nonmatching UUID', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(999)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items).toEqual([]);
    expect(response.body.hasMore).toBe(false);
  });

  it('normalizes UUID casing for the filter', async () => {
    const response = await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12).toUpperCase()}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(200);
    expect(response.body.items.map((item: { authUserId: string }) => item.authUserId)).toEqual([id(12)]);
  });

  it('rejects an invalid UUID filter', async () => {
    await request(app.getHttpServer())
      .get('/staff?limit=10&offset=0&authUserId=not-a-uuid')
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', atlas)
      .expect(400);
  });

  it('is denied for a manager', async () => {
    await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer manager')
      .set('X-Organization-Id', atlas)
      .expect(403);
  });

  it('is denied for another organization', async () => {
    await request(app.getHttpServer())
      .get(`/staff?limit=10&offset=0&authUserId=${id(12)}`)
      .set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', rif)
      .expect(403);
  });
});
