import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import request from 'supertest';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { sql } from 'drizzle-orm';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService, type DatabaseTransaction } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import { MembershipsController } from '../src/memberships/memberships.controller.js';
import { MembershipsReadService } from '../src/memberships/memberships-read.service.js';
import { MembershipsWriteService } from '../src/memberships/memberships-write.service.js';
import { MembershipPaymentService } from '../src/memberships/membership-payment.service.js';
import { CoverageBatchService } from '../src/memberships/coverage-batch.service.js';

import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';
import {
  customerApiClient,
  customerHttpErrors,
  verifySyntheticCustomerJwt,
} from './support/customer-http-test.js';

const {
  atlas,
  rif,
  suspendedOrg,
  provisioningOrg,
  atlasOne,
  atlasTwo,
  suspendedSite,
  atlasOwner,
} = customerFixture;

let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let database: DatabaseService;
let app: INestApplication;

const {
  validation: validationErrorBody,
  forbidden: forbiddenBody,
  notFound: notFoundBody,
  businessConflict: businessConflictBody,
} = customerHttpErrors;

const api = (token = 'owner', organizationId = atlas) =>
  customerApiClient(app, atlas)(token, organizationId);


type MembershipBody = {
  siteId: string;
  memberId: string;
  planId: string;
  startDate: string;
  endDate: string;
  status?: 'active' | 'expired' | 'cancelled' | 'suspended';
};

const membershipBody = (
  overrides: Partial<MembershipBody> = {},
): MembershipBody => ({
  siteId: atlasOne,
  memberId: id(50),
  planId: id(60),
  startDate: '2027-01-01',
  endDate: '2027-01-31',
  ...overrides,
});

async function seedMembershipApiFixtures(
  adminClient: CustomerPostgresHarness['admin'],
): Promise<void> {
  await adminClient.unsafe(`
    UPDATE app.memberships
    SET created_at = '2026-01-01T00:00:00Z'
    WHERE organization_id = '00000000-0000-4000-8000-000000000001'
  `);

  await adminClient.unsafe(`
    INSERT INTO app.membership_plans (
      id,
      organization_id,
      name,
      duration_months,
      price,
      currency,
      is_active
    )
    VALUES
      (
        '00000000-0000-4000-8000-000000000063',
        '00000000-0000-4000-8000-000000000001',
        'Inactive Atlas Plan',
        1,
        200.00,
        'MAD',
        false
      ),
      (
        '00000000-0000-4000-8000-000000000064',
        '00000000-0000-4000-8000-000000000001',
        'Atlas Premium',
        12,
        2000.00,
        'MAD',
        true
      )
  `);

  await adminClient.unsafe(`
    INSERT INTO app.memberships (
      id,
      organization_id,
      site_id,
      customer_id,
      membership_plan_id,
      start_date,
      end_date,
      status,
      created_at
    )
    VALUES
      (
        '00000000-0000-4000-8000-000000000074',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000020',
        '00000000-0000-4000-8000-000000000050',
        '00000000-0000-4000-8000-000000000060',
        '2026-12-01',
        '2026-12-31',
        'expired',
        '2026-02-01T00:00:00Z'
      ),
      (
        '00000000-0000-4000-8000-000000000075',
        '00000000-0000-4000-8000-000000000001',
        '00000000-0000-4000-8000-000000000020',
        '00000000-0000-4000-8000-000000000050',
        '00000000-0000-4000-8000-000000000060',
        '2027-01-01',
        '2027-01-31',
        'suspended',
        '2026-03-01T00:00:00Z'
      )
  `);
}

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template' });
  admin = harness.admin;
  database = harness.database;

  await seedMembershipApiFixtures(admin);

  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [MembershipsController],
    providers: [
      SupabaseJwtGuard,
      { provide: CredentialGateService, useValue: gate },
      {
        provide: SupabaseJwtService,
        useValue: {
          verify: verifySyntheticCustomerJwt,
        },
      },
      {
        provide: MembershipsReadService,
        useValue: new MembershipsReadService(database, RbacRolloutState.disabled(), gate),
      },
      { provide: MembershipsWriteService, useValue: new MembershipsWriteService(database) },
      { provide: MembershipPaymentService, useValue: new MembershipPaymentService(database) },
      { provide: CoverageBatchService, useValue: new CoverageBatchService(database) },
    ],
  }).compile();

  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) {
    await app.close();
  }

  if (harness) {
    await harness.close();
  }
});

describe('Membership HTTP API through restricted PostgreSQL role', () => {
  it('preserves the guarded route response before validating membership list input', async () => {
    const issued = new Date(Date.now() - 60_000);
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
        VALUES (${atlasOwner}, 1, 'change_required', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
      const guarded = await api('owner', 'invalid').get('/memberships/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/memberships?bad=1');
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
      const guarded = await api().get('/memberships/not-a-uuid?bad=1');
      const list = await api().get('/memberships?bad=1');
      expect(guarded.status).toBe(state === 'stale' ? 401 : 403);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
      expect(list.headers['cache-control']).toBe(guarded.headers['cache-control']);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('checks credentials and looks up a missing detail in one identity transaction', async () => {
    const identity = vi.spyOn(database, 'withIdentity');
    try {
      await api().get('/memberships/ffffffff-ffff-4fff-8fff-ffffffffffff').expect(404);
      expect(identity).toHaveBeenCalledTimes(1);
    } finally {
      identity.mockRestore();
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
      await api().get('/memberships').expect(200).expect('Cache-Control', 'private, no-store');
      const guarded = await api('owner', 'invalid').get('/memberships/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/memberships?bad=1');
      expect(guarded.status).toBe(400);
      expect(list.status).toBe(guarded.status);
      expect(list.body).toEqual(guarded.body);
    } finally {
      jwt.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('fails closed when the gate becomes unavailable before either route', async () => {
    const failure = vi.spyOn(database, 'withIdentity').mockRejectedValue(new Error('gate unavailable'));
    try {
      const guarded = await api().get('/memberships/not-a-uuid?bad=1');
      const list = await api().get('/memberships?bad=1');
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
      const response = await api().get('/memberships');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('records one transaction and no repeats for the membership list request', async () => {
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
      controllers: [MembershipsController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(telemetryDatabase),
        { provide: SupabaseJwtService, useValue: { verify: verifySyntheticCustomerJwt } },
        { provide: DatabaseService, useValue: telemetryDatabase },
        { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
        MembershipsReadService,
        { provide: MembershipsWriteService, useValue: new MembershipsWriteService(telemetryDatabase) },
        { provide: MembershipPaymentService, useValue: new MembershipPaymentService(telemetryDatabase) },
        { provide: CoverageBatchService, useValue: new CoverageBatchService(telemetryDatabase) },
      ],
    }).compile();
    const instrumented = module.createNestApplication();
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    instrumented.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    try {
      await instrumented.init();
      await request(instrumented.getHttpServer()).get('/memberships').set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/memberships', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });



  it('uses a fixed number of statements for expanded pages regardless of their size', async () => {
    const original = database.withIdentity.bind(database);
    const statements: Array<{ selects: number; executes: number }> = [];
    const identity = vi.spyOn(database, 'withIdentity').mockImplementation(
      async <T>(
        authUserId: string,
        work: (tx: DatabaseTransaction) => Promise<T>,
        isolationLevel?: 'repeatable read',
        budget?: Parameters<DatabaseService['withIdentity']>[3],
        lane?: Parameters<DatabaseService['withIdentity']>[4],
        bind?: Parameters<DatabaseService['withIdentity']>[5],
      ): Promise<T> =>
        original(authUserId, async (tx) => {
          const select = vi.spyOn(tx, 'select');
          const execute = vi.spyOn(tx, 'execute');
          try { return await work(tx); }
          finally {
            statements.push({ selects: select.mock.calls.length, executes: execute.mock.calls.length });
            select.mockRestore();
            execute.mockRestore();
          }
        }, isolationLevel, budget, lane, bind),
    );
    try {
      const small = await api('manager').get('/memberships?include=relations&limit=1').expect(200);
      const large = await api('manager').get('/memberships?include=relations&limit=100').expect(200);
      expect(small.body.items).toHaveLength(1);
      expect(large.body.items.length).toBeGreaterThan(1);
      expect(statements).toEqual([
        { selects: 2, executes: 0 },
        { selects: 2, executes: 0 },
      ]);
    } finally { identity.mockRestore(); }
  });

  it('expands minimal authorized names while preserving default responses', async () => {
    const expanded = await api().get(`/memberships?include=relations&memberId=${id(50)}&limit=1`).expect(200);
    expect(expanded.body.hasMore).toBe(true);
    expect(expanded.body.items).toHaveLength(1);
    expect(expanded.body.items[0].member).toEqual({ id: id(50), fullName: 'Atlas One', firstName: 'Atlas', lastName: 'One' });
    expect(expanded.body.items[0].plan).toEqual({ id: id(60), name: 'Atlas Monthly' });
    const plain = await api().get('/memberships?limit=1').expect(200);
    expect(plain.body.items[0]).not.toHaveProperty('member');
    expect(plain.body.items[0]).not.toHaveProperty('plan');
  });

  it('keeps expanded names within selected tenant and assigned sites', async () => {
    const manager = await api('manager').get('/memberships?include=relations').expect(200);
    expect(manager.body.items.length).toBeGreaterThan(0);
    for (const item of manager.body.items) {
      expect(item.siteId).toBe(atlasOne);
      expect(item.member).toEqual({ id: id(50), fullName: 'Atlas One', firstName: 'Atlas', lastName: 'One' });
    }
    const rifResult = await api('dualManager', rif).get('/memberships?include=relations').expect(200);
    expect(rifResult.body.items).toHaveLength(1);
    expect(rifResult.body.items[0].member).toEqual({ id: id(52), fullName: 'Rif Only', firstName: 'Rif', lastName: 'Only' });
    expect(rifResult.body.items[0].plan).toEqual({ id: id(61), name: 'Rif Monthly' });
    await api().get(`/memberships?include=relations&memberId=${id(52)}`).expect(404);
    await api('manager').get(`/memberships?include=relations&memberId=${id(51)}`).expect(404);
    await api('revokedManager').get('/memberships?include=relations').expect(403);
    const empty = await api('zeroSiteManager').get('/memberships?include=relations').expect(200);
    expect(empty.body.items).toEqual([]);
  });

  it('retains authorized historical names for suspended organizations', async () => {
    const response = await api('suspendedOwner', suspendedOrg).get('/memberships?include=relations').expect(200);
    expect(response.body.items).toHaveLength(1);
    expect(response.body.items[0].member).toEqual({ id: id(53), fullName: 'Suspended Member', firstName: 'Suspended', lastName: 'Member' });
    expect(response.body.items[0].plan).toEqual({ id: id(62), name: 'Suspended Monthly' });
  });

  it.each(['include=all', 'include=', 'include=relations&include=relations'])(
    'rejects invalid expansion query %s', async (query) => {
      const response = await api().get(`/memberships?${query}`).expect(400);
      expect(response.body).toEqual(validationErrorBody);
    },
  );

  it('uses the restricted gymtrack_runtime database role', async () => {
    const roles = await database.db.execute(
      sql.raw('SELECT current_user, session_user'),
    );

    expect(roles[0]).toMatchObject({
      current_user: 'gymtrack_runtime',
      session_user: 'gymtrack_runtime',
    });
  });

  it('returns Owner memberships scoped to the selected organization', async () => {
    const response = await api()
      .get('/memberships')
      .expect(200)
      .expect('Cache-Control', 'private, no-store');

    const ids = response.body.items.map(
      (item: { id: string }) => item.id,
    );

    expect(ids).toContain(id(70));
    expect(ids).toContain(id(71));
    expect(ids).not.toContain(id(72));

    expect(
      response.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === atlas,
      ),
    ).toBe(true);
  });

  it('maps persistence customerId and membershipPlanId to memberId and planId', async () => {
    const response = await api()
      .get(`/memberships/${id(70)}`)
      .expect(200);

    expect(response.body).toMatchObject({
      id: id(70),
      organizationId: atlas,
      siteId: atlasOne,
      memberId: id(50),
      planId: id(60),
      startDate: '2026-10-01',
      endDate: '2026-11-01',
      status: 'active',
    });

    expect(response.body).not.toHaveProperty('customerId');
    expect(response.body).not.toHaveProperty('membershipPlanId');
  });

  it('projects authorized member and plan summaries on the detail read', async () => {
    const response = await api()
      .get(`/memberships/${id(70)}?include=relations`)
      .expect(200);

    expect(response.body).toMatchObject({
      id: id(70),
      relations: {
        member: {
          access: 'granted',
          id: id(50),
          organizationId: atlas,
          siteId: atlasOne,
          firstName: 'Atlas',
          lastName: 'One',
        },
        plan: {
          access: 'granted',
          id: id(60),
          organizationId: atlas,
          name: 'Atlas Monthly',
          price: '250.00',
          currency: 'MAD',
          durationMonths: 1,
        },
      },
    });
    expect(Object.keys(response.body.relations.member).sort()).toEqual([
      'access',
      'firstName',
      'fullName',
      'id',
      'lastName',
      'organizationId',
      'siteId',
    ]);
    expect(Object.keys(response.body.relations.plan).sort()).toEqual([
      'access',
      'currency',
      'durationMonths',
      'id',
      'name',
      'organizationId',
      'price',
    ]);
  });

  it('rejects an unsupported detail relation projection', async () => {
    for (const query of ['?include=all', '?include=', '?include=relations&include=relations', '?unknown=1']) {
      const response = await api()
        .get(`/memberships/${id(70)}${query}`)
        .expect(400);
      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('limits Manager reads to assigned sites', async () => {
    const response = await api('manager')
      .get('/memberships')
      .expect(200);

    const ids = response.body.items.map(
      (item: { id: string }) => item.id,
    );

    expect(ids).toContain(id(70));
    expect(ids).not.toContain(id(71));

    expect(
      response.body.items.every(
        (item: { siteId: string }) => item.siteId === atlasOne,
      ),
    ).toBe(true);
  });

  it('returns an empty list for a zero-site Manager', async () => {
    const response = await api('zeroSiteManager')
      .get('/memberships')
      .expect(200);

    expect(response.body).toEqual({
      items: [],
      limit: 25,
      offset: 0,
      hasMore: false,
    });
  });

  it('isolates memberships by selected organization for a dual-org Manager', async () => {
    const atlasResponse = await api('dualManager', atlas)
      .get('/memberships')
      .expect(200);

    expect(
      atlasResponse.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === atlas,
      ),
    ).toBe(true);

    const rifResponse = await api('dualManager', rif)
      .get('/memberships')
      .expect(200);

    expect(
      rifResponse.body.items.every(
        (item: { organizationId: string }) =>
          item.organizationId === rif,
      ),
    ).toBe(true);

    expect(
      rifResponse.body.items.map(
        (item: { id: string }) => item.id,
      ),
    ).toContain(id(72));
  });

  it('rejects Platform Admin only, revoked staff and no-staff identities', async () => {
    const platformOnly = await api('platformOnly')
      .get('/memberships')
      .expect(403);

    const revokedManager = await api('revokedManager')
      .get('/memberships')
      .expect(403);

    const noStaff = await api('noStaff')
      .get('/memberships')
      .expect(403);

    expect(platformOnly.body).toEqual(forbiddenBody);
    expect(revokedManager.body).toEqual(forbiddenBody);
    expect(noStaff.body).toEqual(forbiddenBody);
  });

  it('returns generic 404 for foreign and missing membership details', async () => {
    const foreign = await api()
      .get(`/memberships/${id(72)}`)
      .expect(404);

    const missing = await api()
      .get(`/memberships/${id(999)}`)
      .expect(404);

    expect(foreign.body).toEqual(notFoundBody);
    expect(missing.body).toEqual(notFoundBody);
    expect(foreign.body).toEqual(missing.body);
  });

  it('returns generic 404 when a Manager guesses a membership at another site', async () => {
    const response = await api('manager')
      .get(`/memberships/${id(71)}`)
      .expect(404);

    expect(response.body).toEqual(notFoundBody);
  });

  it('filters by siteId, memberId and status', async () => {
    const bySite = await api()
      .get(`/memberships?siteId=${atlasOne}`)
      .expect(200);

    expect(
      bySite.body.items.every(
        (item: { siteId: string }) => item.siteId === atlasOne,
      ),
    ).toBe(true);

    const byMember = await api()
      .get(`/memberships?memberId=${id(50)}`)
      .expect(200);

    expect(
      byMember.body.items.every(
        (item: { memberId: string }) => item.memberId === id(50),
      ),
    ).toBe(true);

    const byStatus = await api()
      .get('/memberships?status=expired')
      .expect(200);

    expect(
      byStatus.body.items.every(
        (item: { status: string }) => item.status === 'expired',
      ),
    ).toBe(true);

    expect(
      byStatus.body.items.map(
        (item: { id: string }) => item.id,
      ),
    ).toContain(id(74));
  });

  it('combines list filters with AND semantics', async () => {
    const response = await api()
      .get(
        `/memberships?siteId=${atlasOne}&memberId=${id(50)}&status=suspended`,
      )
      .expect(200);

    expect(
      response.body.items.map(
        (item: { id: string }) => item.id,
      ),
    ).toEqual([id(75)]);
  });

  it('returns 403 for an inaccessible siteId filter', async () => {
    const response = await api('manager')
      .get(`/memberships?siteId=${atlasTwo}`)
      .expect(403);

    expect(response.body).toEqual(forbiddenBody);
  });

  it('returns 404 for an inaccessible or missing memberId filter', async () => {
    const inaccessible = await api('manager')
      .get(`/memberships?memberId=${id(51)}`)
      .expect(404);

    const missing = await api()
      .get(`/memberships?memberId=${id(999)}`)
      .expect(404);

    expect(inaccessible.body).toEqual(notFoundBody);
    expect(missing.body).toEqual(notFoundBody);
  });

  it('validates list query keys, repeated values and pagination bounds', async () => {
    const invalidQueries = [
      `planId=${id(60)}`,
      `siteId=${atlasOne}&siteId=${atlasTwo}`,
      `memberId=${id(50)}&memberId=${id(51)}`,
      'status=unknown',
      'limit=0',
      'limit=101',
      'offset=-1',
      'offset=100001',
      'unknown=value',
    ];

    for (const query of invalidQueries) {
      const response = await api()
        .get(`/memberships?${query}`)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('returns stable pagination and hasMore without total', async () => {
    const firstPage = await api()
      .get('/memberships?limit=2&offset=0')
      .expect(200);

    expect(firstPage.body.limit).toBe(2);
    expect(firstPage.body.offset).toBe(0);
    expect(firstPage.body.hasMore).toBe(true);
    expect(Object.hasOwn(firstPage.body, 'total')).toBe(false);

    const exhausted = await api()
      .get('/memberships?limit=1&offset=100000')
      .expect(200);

    expect(exhausted.body).toEqual({
      items: [],
      limit: 1,
      offset: 100000,
      hasMore: false,
    });
  });

  it('returns the same rows in the same order when expanded pages are read one by one', async () => {
    const plain = await api().get('/memberships?limit=100').expect(200);
    const ids = plain.body.items.map((item: { id: string }) => item.id);
    expect(ids.length).toBeGreaterThan(3);
    const paged: string[] = [];
    for (let offset = 0; offset < ids.length; offset += 2) {
      const page = await api().get(`/memberships?include=relations&limit=2&offset=${offset}`).expect(200);
      expect(page.body.hasMore).toBe(offset + 2 < ids.length);
      paged.push(...page.body.items.map((item: { id: string }) => item.id));
    }
    expect(paged).toEqual(ids);
  });

  it('rejects malformed membership IDs', async () => {
    const response = await api()
      .get('/memberships/not-a-uuid')
      .expect(400);

    expect(response.body).toEqual(validationErrorBody);
  });

  it('allows Owner to create an explicit-date membership', async () => {
    const response = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2027-02-01',
          endDate: '2027-02-28',
        }),
      )
      .expect(201)
      .expect('Cache-Control', 'private, no-store');

    expect(response.body).toMatchObject({
      organizationId: atlas,
      siteId: atlasOne,
      memberId: id(50),
      planId: id(60),
      startDate: '2027-02-01',
      endDate: '2027-02-28',
      status: 'active',
    });

    expect(typeof response.body.id).toBe('string');
    expect(typeof response.body.createdAt).toBe('string');
    expect(typeof response.body.updatedAt).toBe('string');
  });

  it('allows Manager to create a membership at an assigned site', async () => {
    const response = await api('manager')
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2027-03-01',
          endDate: '2027-03-31',
          status: 'active',
        }),
      )
      .expect(201);

    expect(response.body).toMatchObject({
      organizationId: atlas,
      siteId: atlasOne,
      memberId: id(50),
      planId: id(60),
      status: 'active',
    });
  });

  it('rejects Manager creation at an unassigned site', async () => {
    const response = await api('manager')
      .post('/memberships')
      .send(
        membershipBody({
          siteId: atlasTwo,
          memberId: id(51),
          startDate: '2027-04-01',
          endDate: '2027-04-30',
        }),
      )
      .expect(403);

    expect(response.body).toEqual(forbiddenBody);
  });

  it('rejects foreign related member and plan IDs with generic 404', async () => {
    const foreignMember = await api()
      .post('/memberships')
      .send(
        membershipBody({
          memberId: id(52),
          startDate: '2027-05-01',
          endDate: '2027-05-31',
        }),
      )
      .expect(404);

    const foreignPlan = await api()
      .post('/memberships')
      .send(
        membershipBody({
          planId: id(61),
          startDate: '2027-05-01',
          endDate: '2027-05-31',
        }),
      )
      .expect(404);

    expect(foreignMember.body).toEqual(notFoundBody);
    expect(foreignPlan.body).toEqual(notFoundBody);
  });

  it('rejects a member and requested site mismatch', async () => {
    const response = await api()
      .post('/memberships')
      .send(
        membershipBody({
          memberId: id(51),
          startDate: '2027-06-01',
          endDate: '2027-06-30',
        }),
      )
      .expect(409);

    expect(response.body).toEqual(businessConflictBody);
  });

  it('rejects inactive members and inactive plans on creation', async () => {
    const inactiveMember = await api()
      .post('/memberships')
      .send(
        membershipBody({
          siteId: atlasTwo,
          memberId: id(54),
          startDate: '2027-07-01',
          endDate: '2027-07-31',
        }),
      )
      .expect(409);

    const inactivePlan = await api()
      .post('/memberships')
      .send(
        membershipBody({
          planId: id(63),
          startDate: '2027-07-01',
          endDate: '2027-07-31',
        }),
      )
      .expect(409);

    expect(inactiveMember.body).toEqual(businessConflictBody);
    expect(inactivePlan.body).toEqual(businessConflictBody);
  });

  it('accepts equal start and end dates', async () => {
    const response = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2027-08-15',
          endDate: '2027-08-15',
        }),
      )
      .expect(201);

    expect(response.body.startDate).toBe('2027-08-15');
    expect(response.body.endDate).toBe('2027-08-15');
  });

  it('rejects invalid calendar dates and reversed date ranges', async () => {
    const invalidCalendar = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2027-02-30',
          endDate: '2027-03-01',
        }),
      )
      .expect(400);

    const reversed = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2027-09-30',
          endDate: '2027-09-01',
        }),
      )
      .expect(400);

    expect(invalidCalendar.body).toEqual(validationErrorBody);
    expect(reversed.body).toEqual(validationErrorBody);
  });

  it('rejects missing, unknown and immutable POST fields', async () => {
    const invalidBodies: Record<string, unknown>[] = [
      {
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      },
      {
        siteId: atlasOne,
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        endDate: '2027-01-31',
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
        organizationId: rif,
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
        id: id(500),
      },
      {
        siteId: atlasOne,
        memberId: id(50),
        planId: id(60),
        startDate: '2027-01-01',
        endDate: '2027-01-31',
        unknown: true,
      },
    ];

    for (const body of invalidBodies) {
      const response = await api()
        .post('/memberships')
        .send(body)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('allows explicit membership status values', async () => {
    const statuses = [
      'active',
      'expired',
      'cancelled',
      'suspended',
    ] as const;

    for (const [index, status] of statuses.entries()) {
      const response = await api()
        .post('/memberships')
        .send(
          membershipBody({
            startDate: `2028-0${index + 1}-01`,
            endDate: `2028-0${index + 1}-15`,
            status,
          }),
        )
        .expect(201);

      expect(response.body.status).toBe(status);
    }
  });

  it('allows multiple overlapping membership records', async () => {
    const first = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2029-01-01',
          endDate: '2029-06-30',
        }),
      )
      .expect(201);

    const second = await api()
      .post('/memberships')
      .send(
        membershipBody({
          startDate: '2029-03-01',
          endDate: '2029-09-30',
        }),
      )
      .expect(201);

    expect(first.body.id).not.toBe(second.body.id);
    expect(first.body.memberId).toBe(id(50));
    expect(second.body.memberId).toBe(id(50));
  });

  it('patches plan, dates and status while preserving immutable identity', async () => {
    await admin.unsafe(`
      UPDATE app.memberships
      SET updated_at = '2020-01-01T00:00:00Z'
      WHERE id = '00000000-0000-4000-8000-000000000070'
    `);

    const before = await api()
      .get(`/memberships/${id(70)}`)
      .expect(200);

    const response = await api()
      .patch(`/memberships/${id(70)}`)
      .send({
        planId: id(64),
        startDate: '2026-10-05',
        endDate: '2026-12-31',
        status: 'suspended',
      })
      .expect(200)
      .expect('Cache-Control', 'private, no-store');

    expect(response.body).toMatchObject({
      id: id(70),
      organizationId: atlas,
      siteId: atlasOne,
      memberId: id(50),
      planId: id(64),
      startDate: '2026-10-05',
      endDate: '2026-12-31',
      status: 'suspended',
    });

    expect(response.body.createdAt).toBe(before.body.createdAt);

    expect(
      Date.parse(response.body.updatedAt),
    ).toBeGreaterThan(
      Date.parse('2020-01-01T00:00:00Z'),
    );
  });

  it('validates partial date PATCH against the persisted counterpart', async () => {
    const invalidStart = await api()
      .patch(`/memberships/${id(71)}`)
      .send({
        startDate: '2026-12-01',
      })
      .expect(400);

    expect(invalidStart.body).toEqual(validationErrorBody);

    const invalidEnd = await api()
      .patch(`/memberships/${id(71)}`)
      .send({
        endDate: '2026-09-01',
      })
      .expect(400);

    expect(invalidEnd.body).toEqual(validationErrorBody);

    const validEnd = await api()
      .patch(`/memberships/${id(71)}`)
      .send({
        endDate: '2026-12-01',
      })
      .expect(200);

    expect(validEnd.body.startDate).toBe('2026-10-01');
    expect(validEnd.body.endDate).toBe('2026-12-01');
  });

  it('allows editing an existing membership for an inactive Member', async () => {
    const membershipId = id(180);

    await admin`
      INSERT INTO app.memberships (
        id,
        organization_id,
        site_id,
        customer_id,
        membership_plan_id,
        start_date,
        end_date,
        status
      )
      VALUES (
        ${membershipId},
        ${atlas},
        ${atlasTwo},
        ${id(54)},
        ${id(60)},
        ${'2030-01-01'},
        ${'2030-01-31'},
        ${'active'}
      )
    `;

    const response = await api()
      .patch(`/memberships/${membershipId}`)
      .send({
        status: 'cancelled',
      })
      .expect(200);

    expect(response.body.memberId).toBe(id(54));
    expect(response.body.status).toBe('cancelled');
  });

  it('allows date or status edits when the existing plan became inactive', async () => {
    const membershipId = id(181);

    await admin`
      INSERT INTO app.memberships (
        id,
        organization_id,
        site_id,
        customer_id,
        membership_plan_id,
        start_date,
        end_date,
        status
      )
      VALUES (
        ${membershipId},
        ${atlas},
        ${atlasOne},
        ${id(50)},
        ${id(63)},
        ${'2030-02-01'},
        ${'2030-02-28'},
        ${'active'}
      )
    `;

    const response = await api()
      .patch(`/memberships/${membershipId}`)
      .send({
        endDate: '2030-03-15',
        status: 'expired',
      })
      .expect(200);

    expect(response.body.planId).toBe(id(63));
    expect(response.body.endDate).toBe('2030-03-15');
    expect(response.body.status).toBe('expired');
  });

  it('rejects replacing the plan with an inactive plan', async () => {
    const response = await api()
      .patch(`/memberships/${id(74)}`)
      .send({
        planId: id(63),
      })
      .expect(409);

    expect(response.body).toEqual(businessConflictBody);
  });

  it('refuses a guarded agreement correction for a membership that carries coverage', async () => {
    // GYM-92 keeps the financial guard intact for staff that can observe the
    // coverage: a plan or date correction on a membership with a period is a
    // business conflict, and the recorded status stays writable.
    const membershipId = id(182);

    await admin`
      INSERT INTO app.memberships (
        id,
        organization_id,
        site_id,
        customer_id,
        membership_plan_id,
        start_date,
        end_date,
        status
      )
      VALUES (
        ${membershipId},
        ${atlas},
        ${atlasOne},
        ${id(50)},
        ${id(60)},
        ${'2030-03-01'},
        ${'2030-03-31'},
        ${'active'}
      )
    `;

    await admin`
      INSERT INTO app.membership_periods (
        organization_id,
        site_id,
        customer_id,
        membership_id,
        starts_on,
        ends_on_exclusive,
        due_date,
        price_minor,
        status
      )
      VALUES (
        ${atlas},
        ${atlasOne},
        ${id(50)},
        ${membershipId},
        ${'2030-03-01'},
        ${'2030-04-01'},
        ${'2030-03-01'},
        25000,
        ${'expected'}
      )
    `;

    const denied = await api()
      .patch(`/memberships/${membershipId}`)
      .send({
        endDate: '2030-04-15',
      })
      .expect(409);

    expect(denied.body).toEqual(businessConflictBody);
    const stored = await admin`SELECT end_date::text AS end_date
      FROM app.memberships WHERE id = ${membershipId}`;
    expect(stored[0]?.end_date).toBe('2030-03-31');

    const patched = await api()
      .patch(`/memberships/${membershipId}`)
      .send({
        status: 'suspended',
      })
      .expect(200);

    expect(patched.body).toMatchObject({
      id: membershipId,
      status: 'suspended',
    });
  });

  it('returns generic 404 for foreign and missing PATCH targets', async () => {
    const foreign = await api()
      .patch(`/memberships/${id(72)}`)
      .send({
        status: 'cancelled',
      })
      .expect(404);

    const missing = await api()
      .patch(`/memberships/${id(999)}`)
      .send({
        status: 'cancelled',
      })
      .expect(404);

    expect(foreign.body).toEqual(notFoundBody);
    expect(missing.body).toEqual(notFoundBody);
    expect(foreign.body).toEqual(missing.body);
  });

  it('rejects empty, unknown and immutable PATCH fields', async () => {
    const invalidBodies: Record<string, unknown>[] = [
      {},
      { id: id(999) },
      { organizationId: rif },
      { siteId: atlasTwo },
      { memberId: id(51) },
      { createdAt: '2026-01-01T00:00:00Z' },
      { updatedAt: '2026-01-01T00:00:00Z' },
      { unknown: true },
      { status: 'unknown' },
      { startDate: 'not-a-date' },
    ];

    for (const body of invalidBodies) {
      const response = await api()
        .patch(`/memberships/${id(74)}`)
        .send(body)
        .expect(400);

      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('keeps suspended reads available while rejecting suspended and provisioning writes', async () => {
    const read = await api('suspendedOwner', suspendedOrg)
      .get('/memberships')
      .expect(200);

    expect(
      read.body.items.map(
        (item: { id: string }) => item.id,
      ),
    ).toContain(id(73));

    const suspendedWrite = await api(
      'suspendedOwner',
      suspendedOrg,
    )
      .post('/memberships')
      .send({
        siteId: suspendedSite,
        memberId: id(53),
        planId: id(62),
        startDate: '2031-01-01',
        endDate: '2031-01-31',
      })
      .expect(409);

    expect(suspendedWrite.body.code).toBe(
      'ORGANIZATION_NOT_ACTIVE',
    );

    const provisioningWrite = await api(
      'provisioningOwner',
      provisioningOrg,
    )
      .post('/memberships')
      .send({
        siteId: suspendedSite,
        memberId: id(53),
        planId: id(62),
        startDate: '2031-01-01',
        endDate: '2031-01-31',
      })
      .expect(409);

    expect(provisioningWrite.body.code).toBe(
      'ORGANIZATION_NOT_ACTIVE',
    );
  });

  it('rechecks revoked Manager membership on the next request', async () => {
    const before = await api('manager')
      .get('/memberships')
      .expect(200);

    expect(before.body.items.length).toBeGreaterThan(0);

    await admin.unsafe(`
      UPDATE app.staff_memberships
      SET revoked_at = now()
      WHERE id = '00000000-0000-4000-8000-000000000033'
    `);

    const after = await api('manager')
      .get('/memberships')
      .expect(403);

    expect(after.body).toEqual(forbiddenBody);
  });

  it('does not leak internal database diagnostics', async () => {
    await admin.unsafe(`
      CREATE FUNCTION public.fail_membership_insert()
      RETURNS trigger
      LANGUAGE plpgsql
      AS $$
      BEGIN
        IF NEW.start_date = '2099-01-01'::date THEN
          RAISE EXCEPTION 'private membership trigger detail';
        END IF;
        RETURN NEW;
      END
      $$
    `);

    await admin.unsafe(`
      CREATE TRIGGER fail_membership_insert
      AFTER INSERT ON app.memberships
      FOR EACH ROW
      EXECUTE FUNCTION public.fail_membership_insert()
    `);

    try {
      const response = await api()
        .post('/memberships')
        .send(
          membershipBody({
            startDate: '2099-01-01',
            endDate: '2099-01-31',
          }),
        )
        .expect(500)
        .expect('Cache-Control', 'private, no-store');

      expect(JSON.stringify(response.body)).not.toContain(
        'private membership trigger detail',
      );

      const rows = await admin`
        SELECT count(*)::int AS count
        FROM app.memberships
        WHERE start_date = '2099-01-01'
      `;

      expect(rows[0]?.count).toBe(0);
    } finally {
      await admin.unsafe(`
        DROP TRIGGER IF EXISTS fail_membership_insert
        ON app.memberships
      `);

      await admin.unsafe(`
        DROP FUNCTION IF EXISTS public.fail_membership_insert()
      `);
    }
  });

  it('proves the restricted role cannot write generated columns', async () => {
    const failure = await database
      .withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.memberships (
            id,
            organization_id,
            site_id,
            customer_id,
            membership_plan_id,
            start_date,
            end_date,
            status
          )
          VALUES (
            ${id(998)},
            ${atlas},
            ${atlasOne},
            ${id(50)},
            ${id(60)},
            ${'2032-01-01'},
            ${'2032-01-31'},
            ${'active'}
          )
        `),
      )
      .catch((error: unknown) => error);

    expectDatabaseCode(failure, '42501');

    const rows = await admin`
      SELECT count(*)::int AS count
      FROM app.memberships
      WHERE id = ${id(998)}
    `;

    expect(rows[0]?.count).toBe(0);
  });
});
