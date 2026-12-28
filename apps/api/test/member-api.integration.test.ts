import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { vi } from 'vitest';
import { InMemoryLogRecordExporter } from '@opentelemetry/sdk-logs';
import { InMemorySpanExporter } from '@opentelemetry/sdk-trace';
import { AggregationTemporality, InMemoryMetricExporter } from '@opentelemetry/sdk-metrics';
import { RbacRolloutState } from '../src/authorization/rbac-rollout.js';
import { CredentialGateService } from '../src/auth/credential-gate.service.js';
import { readTelemetrySettings } from '../src/telemetry/telemetry.config.js';
import { createTelemetry } from '../src/telemetry/telemetry.js';
import { setActiveTelemetryRuntime } from '../src/telemetry/telemetry.runtime.js';
import { sql } from 'drizzle-orm';
import request from 'supertest';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { RegisterAndCollectService } from '../src/members/register-and-collect.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { DatabaseService } from '../src/database/database.service.js';
import { realCredentialGateProvider } from './support/credential-gate-test-double.js';
import {
  customerFixture,
  expectDatabaseCode,
  id,
  startCustomerPostgres,
  type CustomerPostgresHarness,
} from './support/customer-postgres-harness.js';

const { atlas, atlasOne, atlasOwner } = customerFixture;
let harness: CustomerPostgresHarness | undefined;
let admin: CustomerPostgresHarness['admin'];
let observer: NonNullable<CustomerPostgresHarness['observer']>;
let database: DatabaseService;
let app: INestApplication;

const jwtUsers: Record<string, string> = {
  owner: id(11),
  manager: id(10),
  twoSiteManager: id(12),
  zeroSiteManager: id(13),
  platformOnly: id(14),
  suspendedOwner: id(16),
  provisioningOwner: id(17),
  revokedManager: id(15),
  noStaff: id(19),
};
const verifyJwt = async (token: string) => {
  const userId = jwtUsers[token];
  if (!userId) throw new Error('Invalid synthetic JWT');
  return { id: userId };
};
const unauthenticatedBody = {
  statusCode: 401,
  error: 'Unauthorized',
  code: 'UNAUTHENTICATED',
  message: 'Not authenticated',
};
const validationErrorBody = {
  statusCode: 400,
  error: 'Bad Request',
  code: 'VALIDATION_ERROR',
  message: 'Invalid request',
};
const forbiddenBody = {
  statusCode: 403,
  error: 'Forbidden',
  code: 'FORBIDDEN',
  message: 'Access denied',
};
const api = (token = 'owner', organizationId = id(1)) => ({
  get: (path: string) => request(app.getHttpServer()).get(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
  post: (path: string) => request(app.getHttpServer()).post(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
  patch: (path: string) => request(app.getHttpServer()).patch(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
});

async function seedMemberApiFixtures(admin: CustomerPostgresHarness['admin']): Promise<void> {
  await admin.unsafe("INSERT INTO app.sites(id,organization_id,name) VALUES ('00000000-0000-4000-8000-000000000024', '00000000-0000-4000-8000-000000000001', 'Atlas Three')");
  await admin.unsafe("UPDATE app.customers SET created_at = '2026-01-01T00:00:00Z' WHERE organization_id = '00000000-0000-4000-8000-000000000001'");
  await admin.unsafe("INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES ('00000000-0000-4000-8000-000000000043', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000033', '00000000-0000-4000-8000-000000000021')");
  await admin.unsafe("INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,email,status) VALUES ('00000000-0000-4000-8000-000000000055','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','Percent%Member','Literal','+212600000055',NULL,'active'), ('00000000-0000-4000-8000-000000000056','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','Under_score','Literal','+212600000056',NULL,'active')");
  await admin.unsafe("INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,email,status) VALUES ('00000000-0000-4000-8000-000000000057','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','EmailOnly','Literal','member-only-search@example.test','active')");
}

/**
 * Real-database proof that the restricted grants alone block the ungranted
 * columns. Written as raw SQL because Drizzle cannot emit a column-limited
 * INSERT: its typed `.values()` helper always names every column in the table.
 */
it('cannot write an ungranted generated column even with granted ones present', async () => {
  const failure = await database
    .withIdentityWrite(atlasOwner, (tx) =>
      tx.execute(sql`
        INSERT INTO app.customers
          (id, organization_id, site_id, first_name, last_name, phone, email, status)
        VALUES (${id(999)}, ${atlas}, ${atlasOne}, ${'Gen'}, ${'Id'}, ${null}, ${null}, ${'active'})
      `),
    )
    .catch((error: unknown) => error);
  expectDatabaseCode(failure, '42501');
  const rows = await admin`SELECT count(*)::int AS count FROM app.customers WHERE first_name = 'Gen'`;
  expect(rows[0]?.count).toBe(0);
});

beforeAll(async () => {
  harness = await startCustomerPostgres({ isolation: 'template', observer: true });
  admin = harness.admin;
  observer = harness.observer!;
  database = harness.database;
  await seedMemberApiFixtures(admin);

  const gate = new CredentialGateService(database);
  const module = await Test.createTestingModule({
    controllers: [MembersController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: CredentialGateService, useValue: gate },
      { provide: MembersReadService, useValue: new MembersReadService(database, RbacRolloutState.disabled(), gate) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
      { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (harness) await harness.close();
});

describe('Member HTTP API through real restricted-role PostgreSQL', () => {
  it('preserves the guarded route response before validating member list input', async () => {
    const issued = new Date(Date.now() - 60_000);
    try {
      await admin`INSERT INTO private.credential_gates
        (auth_user_id, generation, state, organization_id, issued_at, expires_at, invalid_before)
        VALUES (${atlasOwner}, 1, 'change_required', ${atlas}, ${issued}, ${new Date(issued.getTime() + 72 * 60 * 60 * 1000)}, ${issued})`;
      const guarded = await api('owner', 'invalid').get('/members/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/members?bad=1');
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
      const guarded = await api().get('/members/not-a-uuid?bad=1');
      const list = await api().get('/members?bad=1');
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
      await api().get('/members/ffffffff-ffff-4fff-8fff-ffffffffffff').expect(404);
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
      await api().get('/members').expect(200).expect('Cache-Control', 'private, no-store');
      const guarded = await api('owner', 'invalid').get('/members/not-a-uuid?bad=1');
      const list = await api('owner', 'invalid').get('/members?bad=1');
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
      const guarded = await api().get('/members/not-a-uuid?bad=1');
      const list = await api().get('/members?bad=1');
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
      const response = await api().get('/members');
      expect(response.status).toBe(403);
    } finally {
      intercept.mockRestore();
      await admin`DELETE FROM private.credential_gates WHERE auth_user_id = ${atlasOwner}`;
    }
  });

  it('records one transaction and no repeats for the member list request', async () => {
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
      controllers: [MembersController],
      providers: [
        SupabaseJwtGuard,
        realCredentialGateProvider(telemetryDatabase),
        { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
        { provide: DatabaseService, useValue: telemetryDatabase },
        { provide: RbacRolloutState, useValue: RbacRolloutState.disabled() },
        MembersReadService,
        { provide: MembersWriteService, useValue: new MembersWriteService(telemetryDatabase) },
        { provide: RegisterAndCollectService, useValue: new RegisterAndCollectService(telemetryDatabase) },
      ],
    }).compile();
    const instrumented = module.createNestApplication();
    if (!telemetry.middleware) throw new Error('Expected telemetry middleware');
    instrumented.use(telemetry.middleware);
    setActiveTelemetryRuntime(telemetry);
    try {
      await instrumented.init();
      await request(instrumented.getHttpServer()).get('/members').set('Authorization', 'Bearer owner').set('X-Organization-Id', atlas).expect(200);
      await telemetry.flush();
      const events = logs.getFinishedLogRecords().map(({ body }) => {
        if (typeof body !== 'string') throw new Error('Expected JSON telemetry');
        return JSON.parse(body);
      });
      expect(events).toEqual(expect.arrayContaining([
        expect.objectContaining({ route: '/members', db_transactions: 1, db_repeated_transactions: 0 }),
      ]));
    } finally {
      await instrumented.close();
      await telemetry.shutdown();
      setActiveTelemetryRuntime(undefined);
    }
  });


  it('connects through the real restricted runtime role', async () => {
    const roles = await database.db.execute(sql.raw('SELECT current_user, session_user'));
    expect(roles[0]).toMatchObject({ current_user: 'gymtrack_runtime', session_user: 'gymtrack_runtime' });
  });

  it('rechecks one of two Manager assignments on the next request', async () => {
    const before = await api('twoSiteManager').get('/members').expect(200);
    expect(before.body.items.map((item: { id: string }) => item.id)).toContain(id(50));
    expect(before.body.items.map((item: { id: string }) => item.id)).toContain(id(51));
    await admin.unsafe("UPDATE app.site_assignments SET revoked_at = now() WHERE id = '00000000-0000-4000-8000-000000000042'");
    const after = await api('twoSiteManager').get('/members').expect(200);
    expect(after.body.items.map((item: { id: string }) => item.id)).not.toContain(id(50));
    expect(after.body.items.map((item: { id: string }) => item.id)).toContain(id(51));
  });

  it('keeps suspended reads available while rejecting suspended and provisioning writes', async () => {
    const read = await api('suspendedOwner', id(3)).get('/members').expect(200);
    expect(read.body.items.map((item: { id: string }) => item.id)).toContain(id(53));
    await api('suspendedOwner', id(3)).post('/members').send({
      siteId: id(23), firstName: 'Suspended', lastName: 'Write',
    }).expect(409);
    await api('provisioningOwner', id(4)).post('/members').send({
      siteId: id(23), firstName: 'Provisioning', lastName: 'Write',
    }).expect(409);
  });
  it('validates authentication, organization headers, member IDs, and the unversioned route', async () => {
    const missingAuth = await request(app.getHttpServer()).get('/members').set('X-Organization-Id', id(1))
      .expect(401).expect('Cache-Control', 'private, no-store');
    expect(missingAuth.body).toEqual(unauthenticatedBody);

    const invalidBearer = await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer invalid')
      .set('X-Organization-Id', id(1)).expect(401).expect('Cache-Control', 'private, no-store');
    expect(invalidBearer.body).toEqual(unauthenticatedBody);

    const missingOrganization = await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .expect(400).expect('Cache-Control', 'private, no-store');
    expect(missingOrganization.body).toEqual(validationErrorBody);

    const malformedOrganization = await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', 'not-a-uuid').expect(400).expect('Cache-Control', 'private, no-store');
    expect(malformedOrganization.body).toEqual(validationErrorBody);

    const repeatedOrganization = await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', [id(1), id(2)] as unknown as string)
      .expect(400).expect('Cache-Control', 'private, no-store');
    expect(repeatedOrganization.body).toEqual(validationErrorBody);

    const malformedMemberId = await api().get('/members/not-a-uuid')
      .expect(400).expect('Cache-Control', 'private, no-store');
    expect(malformedMemberId.body).toEqual(validationErrorBody);

    const unversioned = await request(app.getHttpServer()).get('/v1/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', id(1)).expect(404);
    expect(unversioned.body).not.toHaveProperty('code');
  });

  it('scopes Owner and dual-organization Manager reads to the selected tenant', async () => {
    const owner = await api().get('/members').expect(200).expect('Cache-Control', 'private, no-store');
    const ownerIds = owner.body.items.map((item: { id: string }) => item.id);
    expect(ownerIds).toContain(id(50));
    expect(ownerIds).toContain(id(51));
    expect(ownerIds).not.toContain(id(52));
    expect(Object.keys(owner.body.items[0]).sort()).toEqual([
      'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
      'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
    ]);

    const atlas = await api('manager', id(1)).get('/members').expect(200);
    expect(atlas.body.items.map((item: { id: string }) => item.id)).toEqual([id(50)]);
    const rif = await api('manager', id(2)).get('/members').expect(200);
    expect(rif.body.items.map((item: { id: string }) => item.id)).toEqual([id(52)]);
  });

  it('returns the same generic 404 for foreign-site, foreign-organization, and missing detail IDs', async () => {
    const detail = await api().get('/members/' + id(50)).expect(200);
    expect(Object.keys(detail.body).sort()).toEqual([
      'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
      'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
    ]);
    const foreignSite = await api('manager', id(1)).get('/members/' + id(51)).expect(404);
    const foreignOrg = await api('manager', id(1)).get('/members/' + id(52)).expect(404);
    const absent = await api('manager', id(1)).get('/members/' + id(999)).expect(404);
    expect(foreignSite.body).toEqual(absent.body);
    expect(foreignOrg.body).toEqual(absent.body);
  });

  it('returns no rows for a zero-site Manager and denies Platform Admin without staff access', async () => {
    const empty = await api('zeroSiteManager').get('/members').expect(200);
    expect(empty.body).toEqual({ items: [], limit: 25, offset: 0, hasMore: false });
    await api('platformOnly').get('/members').expect(403);
    await api('revokedManager').get('/members').expect(403);
    await api('noStaff').get('/members').expect(403);
    await api('platformOnly').post('/members').send({ siteId: id(20), firstName: 'No', lastName: 'Access' }).expect(403);
    await api('revokedManager').post('/members').send({ siteId: id(20), firstName: 'No', lastName: 'Access' }).expect(403);
    await api('platformOnly').patch('/members/' + id(50)).send({ status: 'inactive' }).expect(403);
    await api('revokedManager').patch('/members/' + id(50)).send({ status: 'inactive' }).expect(403);
  });

  it('validates repeated and unknown query parameters and pagination bounds', async () => {
    for (const search of [
      'status=active&status=inactive',
      'q=Atlas&q=Rif',
      'unknown=value',
      'limit=0',
      'limit=101',
      'offset=-1',
      'offset=100001',
    ]) {
      const response = await api().get('/members?' + search).expect(400);
      expect(response.body).toEqual(validationErrorBody);
    }
  });

  it('searches case-insensitive prefixes in names and phone, with literal wildcards', async () => {
    const firstName = await api().get('/members?q=aTl').expect(200);
    expect(firstName.body.items.map((item: { id: string }) => item.id)).toContain(id(50));
    const percent = await api().get('/members?q=Percent%25').expect(200);
    expect(percent.body.items.map((item: { id: string }) => item.id)).toEqual([id(55)]);
    const underscore = await api().get('/members?q=Under%5F').expect(200);
    expect(underscore.body.items.map((item: { id: string }) => item.id)).toEqual([id(56)]);
    const storedPhone = await api().get('/members?q=%2B212600000001').expect(200);
    expect(storedPhone.body.items.map((item: { id: string }) => item.id)).toContain(id(50));
    for (const term of ['tlas', 'teral', '001', '%25', '%5F', '%250001', '%2B0001']) {
      const middleOfField = await api().get('/members?q=' + term).expect(200);
      expect(middleOfField.body.items).toEqual([]);
    }
    const lastName = await api().get('/members?q=Lit').expect(200);
    expect(lastName.body.items.map((item: { id: string }) => item.id)).toEqual([id(57), id(56), id(55)]);
    const blank = await api().get('/members?q=%20%20').expect(200);
    const unfiltered = await api().get('/members').expect(200);
    expect(blank.body.items.map((item: { id: string }) => item.id))
      .toEqual(unfiltered.body.items.map((item: { id: string }) => item.id));
    const emailOnly = await api().get('/members?q=member-only-search%40example.test').expect(200);
    expect(emailOnly.body.items).toEqual([]);
  });

  it('finds a member by any phone format or last digits, only inside the authorized scope', async () => {
    const search = async (q: string, token = 'owner', organizationId = id(1)): Promise<string[]> => {
      const response = await api(token, organizationId).get('/members').query({ q }).expect(200);
      return response.body.items.map((item: { id: string }) => item.id).sort();
    };
    for (const q of [
      '0600000001', '06 00 00 00 01', '06-00-00-00-01', '06.00.00.00.01', '600000001',
      '+212600000001', '+212 (0)6 00 00 00 01', '00212600000001', '212600000001',
    ]) {
      expect(await search(q), q).toEqual([id(50)]);
      expect(await search(q, 'manager', id(2)), q).toEqual([]);
    }
    expect(await search('0600000002', 'manager')).toEqual([]);
    expect(await search('0600000003')).toEqual([]);

    await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status) VALUES
      (${id(58)},${id(1)},${id(21)},'Shared','Digits','+212712340001','active'),
      (${id(59)},${id(2)},${id(22)},'Foreign','Digits','+212512340001','active')`;
    try {
      for (const q of ['0001', '00 01']) {
        expect(await search(q), q).toEqual([id(50), id(58)]);
        expect(await search(q, 'manager'), q).toEqual([id(50)]);
        expect(await search(q, 'manager', id(2)), q).toEqual([id(59)]);
        expect(await search(q, 'zeroSiteManager'), q).toEqual([]);
      }
      await api('platformOnly').get('/members').query({ q: '0001' }).expect(403);
      await api('noStaff').get('/members').query({ q: '0001' }).expect(403);
    } finally {
      await admin`DELETE FROM app.customers WHERE id IN (${id(58)}, ${id(59)})`;
    }
  });

  it('finds an exact displayed member number within the authorized organization and site', async () => {
    const rows = await admin`SELECT id, member_number::text AS number FROM app.customers
      WHERE id IN (${id(50)}, ${id(51)}, ${id(52)}, ${id(54)})`;
    const memberNumber = (memberId: string) => {
      const found = rows.find((row) => row.id === memberId);
      if (!found) throw new Error('Missing synthetic member');
      return 'GT-' + String(found.number).padStart(6, '0');
    };
    const visible = memberNumber(id(50));
    const response = await api().get('/members').query({ q: '  ' + visible.toLowerCase() + '  ' }).expect(200);
    expect(response.body.items.map((member: { id: string; memberNumber: string }) => [member.id, member.memberNumber]))
      .toEqual([[id(50), visible]]);
    expect((await api().get('/members/' + id(50)).expect(200)).body.memberNumber).toBe(visible);
    expect((await api().get('/members').query({ q: 'GT-9999999999999999999' }).expect(200)).body.items).toEqual([]);
    expect((await api().get('/members').query({ q: visible, status: 'inactive' }).expect(200)).body.items).toEqual([]);
    expect((await api('manager').get('/members').query({ q: memberNumber(id(51)) }).expect(200)).body.items).toEqual([]);
    expect((await api().get('/members').query({ q: memberNumber(id(52)) }).expect(200)).body.items).toEqual([]);
    const inactive = await api().get('/members').query({ q: memberNumber(id(54)), status: 'inactive' }).expect(200);
    expect(inactive.body.items.map((member: { id: string }) => member.id)).toEqual([id(54)]);
  });

  it('finds a member by short code only inside the authorized organization and site', async () => {
    const rows = await admin`SELECT id, member_code::text AS code FROM app.customers
      WHERE id IN (${id(50)}, ${id(51)}, ${id(52)})`;
    const code = (memberId: string) => String(rows.find((row) => row.id === memberId)?.code);
    expect(code(id(52))).toBe(code(id(50)));
    expect(code(id(51))).not.toBe(code(id(50)));
    const search = async (q: string, token = 'owner', organizationId = id(1)) => {
      const response = await api(token, organizationId).get('/members').query({ q }).expect(200);
      return response.body.items.map((item: { id: string; memberCode: string }) => [item.id, item.memberCode]);
    };
    expect(await search(` ${code(id(50))} `)).toEqual([[id(50), code(id(50))]]);
    expect(await search(code(id(50)), 'manager', id(2))).toEqual([[id(52), code(id(52))]]);
    expect(await search(code(id(51)))).toEqual([[id(51), code(id(51))]]);
    expect(await search(code(id(51)), 'manager')).toEqual([]);
    expect(await search(code(id(51)), 'manager', id(2))).toEqual([]);
    expect(await search(code(id(50)), 'zeroSiteManager')).toEqual([]);
    expect(await search(code(id(50)).slice(0, 2))).toEqual([]);
    await api('platformOnly').get('/members').query({ q: code(id(50)) }).expect(403);
    await api('noStaff').get('/members').query({ q: code(id(50)) }).expect(403);
  });

  it('applies status and site filters under scope and returns limit+1 hasMore without total', async () => {
    const page = await api().get('/members?limit=1&offset=0').expect(200);
    expect(page.body).toMatchObject({ limit: 1, offset: 0, hasMore: true });
    const exhausted = await api().get('/members?limit=1&offset=100000').expect(200);
    expect(exhausted.body).toMatchObject({ items: [], limit: 1, offset: 100000, hasMore: false });
    expect(Object.hasOwn(page.body, 'total')).toBe(false);
    const ordered = await api().get('/members?limit=100').expect(200);
    const next = await api().get('/members').query({
      limit: 1, offset: 90000, afterId: page.body.items[0].id,
    }).expect(200);
    expect(next.body.items).toEqual(ordered.body.items.slice(1, 2));
    expect(next.body.offset).toBe(90000);
    const hidden = await api('manager').get('/members').query({ afterId: id(51) }).expect(200);
    expect(hidden.body.items).toEqual([]);
    await api().get('/members?afterId=invalid').expect(400);
    const seeded = ordered.body.items.map((item: { id: string }) => item.id)
      .filter((memberId: string) => [id(50), id(51), id(54), id(55), id(56), id(57)].includes(memberId));
    expect(seeded).toEqual([...seeded].sort().reverse());
    const inactive = await api().get('/members?status=inactive').expect(200);
    expect(inactive.body.items.every((item: { status: string }) => item.status === 'inactive')).toBe(true);
    const siteOne = await api().get('/members?siteId=' + id(20)).expect(200);
    expect(siteOne.body.items.length).toBeGreaterThan(0);
    expect(siteOne.body.items.every((item: { siteId: string }) => item.siteId === id(20))).toBe(true);
    await api('manager', id(1)).get('/members?siteId=' + id(24)).expect(403);
    await api().get('/members?siteId=' + id(22)).expect(403);
  });

  it('creates Members with defaults and normalization using only granted columns', async () => {
    const first = await api().post('/members').send({
      siteId: id(20), firstName: '  Same  ', lastName: ' Member ', phone: '0612345678',
      email: ' Member@Example.TEST ',
    }).expect(201).expect('Cache-Control', 'private, no-store');
    expect(first.body).toMatchObject({
      organizationId: id(1), siteId: id(20), firstName: 'Same', lastName: 'Member',
      phone: '+212612345678', email: 'Member@example.test', status: 'active',
    });
    expect(Object.keys(first.body).sort()).toEqual([
      'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
      'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
    ]);
    expect(typeof first.body.createdAt).toBe('string');
    expect(first.body.memberNumber).toMatch(/^GT-\d{6,}$/);
    expect(first.body.memberCode).toMatch(/^[1-9]\d{2,}$/);
    const second = await api().post('/members').send({
      siteId: id(20), firstName: '  Same  ', lastName: ' Member ', phone: '0612345678',
      email: ' Member@Example.TEST ',
    }).expect(201);
    expect(second.body.siteId).toBe(id(20));
    expect(second.body.id).not.toBe(first.body.id);
    expect(Number(second.body.memberCode)).toBe(Number(first.body.memberCode) + 1);
  });

  it('allows Owner creation at both organization sites and Manager creation at assigned sites', async () => {
    const ownerA2 = await api().post('/members').send({
      siteId: id(21), firstName: 'Owner', lastName: 'Created A2',
    }).expect(201);
    expect(ownerA2.body.siteId).toBe(id(21));
    const managerA1 = await api('manager').post('/members').send({
      siteId: id(20), firstName: 'Manager', lastName: 'Created A1',
    }).expect(201);
    expect(managerA1.body.siteId).toBe(id(20));
    const managerA2 = await api('twoSiteManager').post('/members').send({
      siteId: id(21), firstName: 'Manager', lastName: 'Created A2',
    }).expect(201);
    expect(managerA2.body.siteId).toBe(id(21));
    await api().post('/members').send({
      siteId: id(22), firstName: 'Foreign', lastName: 'Site',
    }).expect(403);
  });

  it('rejects unsupported create fields and an unassigned Manager site', async () => {
    const rejectedInputs: Record<string, unknown>[] = [
      { siteId: id(20), firstName: 'Bad', lastName: 'Body', organizationId: id(2) },
      { siteId: id(20), firstName: 'Bad', lastName: 'Body', id: id(99), createdAt: '2026-01-01T00:00:00Z' },
      { siteId: id(20) },
      { siteId: 'bad', firstName: 'Bad', lastName: 'UUID' },
      { siteId: id(20), firstName: ' ', lastName: 'Name' },
      { siteId: id(20), firstName: 'Name', lastName: 'Person', status: 'pending' },
      { siteId: id(20), firstName: 'Name', lastName: 'Person', notes: 'private' },
      { siteId: id(20), firstName: 'Name', lastName: 'Person', authUserId: id(11) },
    ];
    for (const input of rejectedInputs) {
      const response = await api().post('/members').send(input).expect(400);
      expect(response.body).toEqual(validationErrorBody);
    }

    const unassigned = await api('manager')
      .post('/members')
      .send({ siteId: id(24), firstName: 'Denied', lastName: 'Site' })
      .expect(403);
    expect(unassigned.body).toEqual(forbiddenBody);
  });

  it.each([
    ['phone', '123', 'INVALID_MEMBER_PHONE', 'Invalid member phone'],
    ['email', 'not-an-email', 'INVALID_MEMBER_EMAIL', 'Invalid member email'],
  ])('returns safe %s correction codes without creating or changing a member', async (field, value, code, message) => {
    const before = await admin`SELECT id, phone, email FROM app.customers ORDER BY id`;
    const expected = { statusCode: 400, error: 'Bad Request', code, message };
    const created = await api().post('/members').send({
      siteId: id(20), firstName: 'Invalid Contact', lastName: 'Synthetic', [field]: value,
    }).expect(400).expect('Cache-Control', 'private, no-store');
    expect(created.body).toEqual(expected);
    const patched = await api().patch('/members/' + id(50)).send({ [field]: value })
      .expect(400).expect('Cache-Control', 'private, no-store');
    expect(patched.body).toEqual(expected);
    expect(await admin`SELECT id, phone, email FROM app.customers ORDER BY id`).toEqual(before);
  });

  it('patches allowed fields, keeps tenant/site immutable, and conceals inaccessible targets', async () => {
    await admin.unsafe("UPDATE app.customers SET updated_at = '2020-01-01T00:00:00Z' WHERE id = '00000000-0000-4000-8000-000000000050'");
    const before = await api().get('/members/' + id(50)).expect(200);
    const updated = await api('manager').patch('/members/' + id(50))
      .send({ firstName: 'Updated', phone: null, email: null, status: 'inactive' }).expect(200)
      .expect('Cache-Control', 'private, no-store');
    expect(updated.body.firstName).toBe('Updated');
    expect(updated.body.phone).toBeNull();
    expect(updated.body.email).toBeNull();
    expect(updated.body.status).toBe('inactive');
    expect(Object.keys(updated.body).sort()).toEqual([
      'archivedAt', 'createdAt', 'email', 'firstName', 'fullName', 'id', 'lastName', 'memberCode', 'memberNumber', 'organizationId',
      'phone', 'photoVersion', 'siteId', 'status', 'updatedAt',
    ]);
    expect(updated.body.memberNumber).toBe(before.body.memberNumber);
    expect(updated.body.memberCode).toBe(before.body.memberCode);
    expect(updated.body.createdAt).toBe(before.body.createdAt);
    expect(Date.parse(updated.body.updatedAt)).toBeGreaterThan(Date.parse('2020-01-01T00:00:00Z'));
    const ownerUpdate = await api().patch('/members/' + id(50)).send({ lastName: 'Owner Updated' }).expect(200);
    expect(ownerUpdate.body.lastName).toBe('Owner Updated');
    expect(ownerUpdate.body.firstName).toBe('Updated');
    expect(ownerUpdate.body.phone).toBeNull();
    expect(ownerUpdate.body.email).toBeNull();
    expect(ownerUpdate.body.status).toBe('inactive');
    const ownerA2Update = await api().patch('/members/' + id(51)).send({ firstName: 'Owner A2 Updated' }).expect(200);
    expect(ownerA2Update.body.firstName).toBe('Owner A2 Updated');
    await api().patch('/members/' + id(50)).send({ siteId: id(24) }).expect(400);
    await api().patch('/members/' + id(50)).send({ organizationId: id(2) }).expect(400);
    await api().patch('/members/' + id(50)).send({ id: id(99) }).expect(400);
    await api().patch('/members/' + id(50)).send({ createdAt: '2026-01-01T00:00:00Z' }).expect(400);
    await api().patch('/members/' + id(50)).send({ status: 'pending' }).expect(400);
    await api().patch('/members/' + id(50)).send({}).expect(400);
    await api('manager').patch('/members/' + id(51)).send({ status: 'inactive' }).expect(404);
    const foreign = await api().patch('/members/' + id(52)).send({ status: 'inactive' }).expect(404);
    const absent = await api().patch('/members/' + id(999)).send({ status: 'inactive' }).expect(404);
    expect(foreign.body).toEqual(absent.body);
  });

  it('saves, edits, and searches single-word, multi-word, and Arabic fullName members while keeping legacy compatibility', async () => {
    const single = await api().post('/members').send({ siteId: id(20), fullName: 'Hamza' }).expect(201);
    expect(single.body).toMatchObject({ fullName: 'Hamza', firstName: 'Hamza', lastName: '' });

    const multi = await api().post('/members').send({ siteId: id(20), fullName: 'Fatima Zahra El Alami' }).expect(201);
    expect(multi.body).toMatchObject({ fullName: 'Fatima Zahra El Alami', firstName: 'Fatima Zahra El Alami', lastName: '' });

    const arabic = await api().post('/members').send({ siteId: id(20), fullName: 'فاطمة الزهراء العلوي' }).expect(201);
    expect(arabic.body).toMatchObject({ fullName: 'فاطمة الزهراء العلوي', firstName: 'فاطمة الزهراء العلوي', lastName: '' });

    await api().post('/members').send({ siteId: id(20), fullName: '   ' }).expect(400);

    const searchByWord = await api().get('/members?q=El+Alami').expect(200);
    expect(searchByWord.body.items.map((item: { id: string }) => item.id)).toContain(multi.body.id);

    const searchArabic = await api().get('/members?q=' + encodeURIComponent('العلوي')).expect(200);
    expect(searchArabic.body.items.map((item: { id: string }) => item.id)).toContain(arabic.body.id);

    const edited = await api().patch(`/members/${single.body.id}`).send({ fullName: 'Hamza Benjelloun' }).expect(200);
    expect(edited.body).toMatchObject({ fullName: 'Hamza Benjelloun', firstName: 'Hamza Benjelloun', lastName: '' });

    const searchEdited = await api().get('/members?q=Benjelloun').expect(200);
    expect(searchEdited.body.items.map((item: { id: string }) => item.id)).toContain(single.body.id);
  });

  it('rolls back an insert failure and returns no internal diagnostic', async () => {
    await admin.unsafe("CREATE FUNCTION public.fail_member_insert() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.first_name = 'Rollback' THEN RAISE EXCEPTION 'private trigger detail'; END IF; RETURN NEW; END $$");
    await admin.unsafe('CREATE TRIGGER fail_member_insert AFTER INSERT ON app.customers FOR EACH ROW EXECUTE FUNCTION public.fail_member_insert()');
    const response = await api().post('/members').send({
      siteId: id(24), firstName: 'Rollback', lastName: 'Member',
    }).expect(500).expect('Cache-Control', 'private, no-store');
    expect(JSON.stringify(response.body)).not.toContain('private trigger detail');
    const rows = await admin.unsafe("SELECT count(*)::int AS count FROM app.customers WHERE first_name = 'Rollback'");
    expect(rows[0]?.count).toBe(0);
  });

  it('distinguishes a database read failure from an empty list and restores the relation', async () => {
    await admin.unsafe('ALTER TABLE app.customers RENAME TO customers_temporarily_unavailable');
    try {
      const response = await api().get('/members').expect(500).expect('Cache-Control', 'private, no-store');
      expect(response.body.code).toBe('INTERNAL_ERROR');
      expect(response.body).not.toHaveProperty('items', []);
    } finally {
      await admin.unsafe('ALTER TABLE app.customers_temporarily_unavailable RENAME TO customers');
    }
  });

  it('rechecks revoked staff membership on the next request', async () => {
    const allowed = await api('manager').get('/members').expect(200);
    expect(allowed.body.items.map((item: { id: string }) => item.id)).toContain(id(50));

    await admin.unsafe("UPDATE app.staff_memberships SET revoked_at = now() WHERE id = '00000000-0000-4000-8000-000000000030'");
    const revoked = await api('manager').get('/members').expect(403);
    expect(revoked.body).toEqual(forbiddenBody);
  });

  it('uses the shared advisory lock across independent connections before a Member write', async () => {
    let announceLocked: () => void = () => {};
    let releaseLock: () => void = () => {};
    const locked = new Promise<void>((resolve) => { announceLocked = resolve; });
    const released = new Promise<void>((resolve) => { releaseLock = resolve; });
    const suspension = admin.begin(async (tx) => {
      await tx.unsafe('SELECT pg_advisory_xact_lock(hashtextextended($1::uuid::text, 230026))', [id(1)]);
      await tx.unsafe("UPDATE app.organizations SET status = 'suspended' WHERE id = $1", [id(1)]);
      announceLocked();
      await released;
    });
    await locked;
    const pendingWrite = api().post('/members').send({
      siteId: id(24), firstName: 'Race', lastName: 'Member',
    }).then((response) => response, (error: unknown) => { throw error; });
    let waiting = false;
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const rows = await observer.unsafe("SELECT count(*)::int AS count FROM pg_stat_activity WHERE datname = current_database() AND usename = 'gymtrack_runtime' AND wait_event_type = 'Lock' AND wait_event = 'advisory'");
        if (Number(rows[0]?.count) > 0) { waiting = true; break; }
        // quarantine: #109 existing real-time sleep in test
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      releaseLock();
    }
    const response = await pendingWrite;
    await suspension;
    expect(waiting).toBe(true);
    expect(response.status).toBe(409);
    expect(response.body.code).toBe('ORGANIZATION_NOT_ACTIVE');
    const rows = await admin.unsafe("SELECT count(*)::int AS count FROM app.customers WHERE first_name = 'Race'");
    expect(rows[0]?.count).toBe(0);
  });

});
