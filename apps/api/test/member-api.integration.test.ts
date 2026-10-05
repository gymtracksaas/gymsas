import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import request from 'supertest';
import { MembersController } from '../src/members/members.controller.js';
import { MembersReadService } from '../src/members/members-read.service.js';
import { MembersWriteService } from '../src/members/members-write.service.js';
import { SupabaseJwtGuard } from '../src/auth/supabase-jwt.guard.js';
import { SupabaseJwtService } from '../src/auth/supabase-jwt.service.js';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseService } from '../src/database/database.service.js';

/**
 * GYM-39 real-database proof of the customer scoping contract.
 *
 * This deliberately builds its own disposable loopback-only PostgreSQL cluster
 * so it can exercise the real `withCustomerRead` / `withCustomerWrite` /
 * `customerPredicate` helpers against the real restricted `gymtrack_runtime`
 * role with live RLS, instead of the mocked transactions used by the unit
 * tests. It never reads hosted credentials and never touches DEV or PROD.
 *
 * Superuser and service-role access are used only to build fixtures and to
 * assert RLS behaviour. Application authorization is proven exclusively through
 * `gymtrack_runtime`, which is NOSUPERUSER NOBYPASSRLS and owns no business
 * table.
 */
const pgBin = process.env.GYMTRACK_CUSTOMER_TEST_PG_BIN ?? '/usr/lib/postgresql/16/bin';
const asRoot = process.platform !== 'win32' && process.getuid?.() === 0;
const pgRun = (name: string, args: string[]): void => {
  const program = join(pgBin, name);
  execFileSync(
    asRoot ? 'runuser' : program,
    asRoot ? ['-u', 'postgres', '--', program, ...args] : args,
    { stdio: 'ignore', timeout: 120000 },
  );
};

const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const atlas = id(1);
const rif = id(2);
const suspendedOrg = id(3);
const provisioningOrg = id(4);

const atlasOne = id(20);
const atlasTwo = id(21);
const rifOnly = id(22);
const suspendedSite = id(23);

const dualUser = id(10);
const atlasOwner = id(11);
const atlasManager = id(12);
const zeroSiteManager = id(13);
const platformOnly = id(14);
const revokedManager = id(15);
const suspendedOwner = id(16);
const provisioningOwner = id(17);

let admin: ReturnType<typeof postgres>;
let observer: ReturnType<typeof postgres>;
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
const api = (token = 'owner', organizationId = id(1)) => ({
  get: (path: string) => request(app.getHttpServer()).get(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
  post: (path: string) => request(app.getHttpServer()).post(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
  patch: (path: string) => request(app.getHttpServer()).patch(path)
    .set('Authorization', 'Bearer ' + token).set('X-Organization-Id', organizationId),
});
let directory: string;
let port: number;
let started = false;

/**
 * Drizzle wraps a failed query in DrizzleQueryError for some paths but not for
 * others, and the postgres.js error may also surface directly or abort the
 * transaction at commit. Walk to the deepest driver error and assert its code,
 * so the test pins the SQLSTATE rather than the wrapper shape.
 */
function expectDatabaseCode(rejected: unknown, code: string): void {
  let current: unknown = rejected;
  let depth = 0;
  while (current && typeof current === 'object' && depth < 10) {
    const candidate = current as { code?: unknown; cause?: unknown };
    if (candidate.code === code) return;
    current = candidate.cause;
    depth += 1;
  }
  throw new Error(
    `Expected a driver error with code ${code}, received: ${String(rejected)}`,
  );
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
  directory = mkdtempSync('/tmp/gymtrack-customer-scope-');
  // When the Node process is root but PostgreSQL runs as `postgres` (the GitLab
  // CI container case), mkdtempSync leaves this directory root-owned and the
  // postgres user cannot create the cluster inside it. Transfer ownership
  // first, matching the pattern already used by scripts/db/test-isolated.sh and
  // scripts/db/customer-database.test.mjs. A normal non-root developer already
  // owns the directory, so this is a no-op for them.
  if (asRoot) execFileSync('chown', ['-R', 'postgres:postgres', directory]);
  pgRun('initdb', ['-D', join(directory, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8']);
  // Pick a free loopback port so this file can coexist with the other
  // integration suite's cluster in the same run.
  const probe = await import('node:net');
  const server = probe.createServer();
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', () => done()));
  const address = server.address();
  port = typeof address === 'object' && address ? address.port : 55441;
  await new Promise<void>((done) => server.close(() => done()));
  // Keep the Unix socket inside the disposable directory. Without an explicit
  // -k the server tries /var/run/postgresql, which is not writable here and
  // would make startup fail for reasons unrelated to this suite.
  pgRun('pg_ctl', [
    '-D', join(directory, 'data'),
    '-l', join(directory, 'server.log'),
    '-o', `-h 127.0.0.1 -p ${port} -k ${directory}`,
    '-w', 'start',
  ]);
  started = true;

  admin = postgres({
    host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {},
  });
  observer = postgres({
    host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {},
  });
  await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations;
    CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`);
  // Resolve from this file, not the process cwd, which is apps/api under vitest.
  const migrationDir = new URL('../../../supabase/migrations/', import.meta.url);
  for (const name of readdirSync(migrationDir).filter((f) => f.endsWith('.sql')).sort()) {
    await admin.unsafe(readFileSync(new URL(name, migrationDir), 'utf8'));
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
  }
  // The reviewed SQL creates the role without LOGIN; grant it so the test can
  // connect exactly as the deployed runtime does.
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;

  for (const user of [dualUser, atlasOwner, atlasManager, zeroSiteManager, platformOnly,
    revokedManager, suspendedOwner, provisioningOwner]) {
    await admin`INSERT INTO auth.users VALUES (${user})`;
  }
  await admin`INSERT INTO app.organizations(id,name,slug,status) VALUES
    (${atlas},'Atlas','atlas-scope','active'),
    (${rif},'Rif','rif-scope','active'),
    (${suspendedOrg},'Suspended','suspended-scope','suspended'),
    (${provisioningOrg},'Provisioning','provisioning-scope','provisioning')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${atlasOne},${atlas},'Atlas One'),
    (${atlasTwo},${atlas},'Atlas Two'),
    (${rifOnly},${rif},'Rif Only'),
    (${suspendedSite},${suspendedOrg},'Suspended Site')`;
  // dualUser is a manager in Atlas (site atlasOne) and a manager in Rif.
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,revoked_at) VALUES
    (${id(30)},${atlas},${dualUser},'manager',NULL),
    (${id(31)},${rif},${dualUser},'manager',NULL),
    (${id(32)},${atlas},${atlasOwner},'owner',NULL),
    (${id(33)},${atlas},${atlasManager},'manager',NULL),
    (${id(34)},${atlas},${zeroSiteManager},'manager',NULL),
    (${id(35)},${atlas},${revokedManager},'manager','2020-01-01T00:00:00Z'),
    (${id(36)},${suspendedOrg},${suspendedOwner},'owner',NULL),
    (${id(37)},${provisioningOrg},${provisioningOwner},'owner',NULL)`;
  await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
    (${id(40)},${atlas},${id(30)},${atlasOne}),
    (${id(41)},${rif},${id(31)},${rifOnly}),
    (${id(42)},${atlas},${id(33)},${atlasOne})`;
  // Platform admin capability with no owner/manager staff membership anywhere.
  await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${platformOnly})`;

  await admin`INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,status) VALUES
    (${id(50)},${atlas},${atlasOne},'Atlas','One','+212600000001','active'),
    (${id(51)},${atlas},${atlasTwo},'Atlas','Two','+212600000002','active'),
    (${id(52)},${rif},${rifOnly},'Rif','Only','+212600000003','active'),
    (${id(54)},${atlas},${atlasTwo},'Atlas','Inactive','+212600000004','inactive'),
    (${id(53)},${suspendedOrg},${suspendedSite},'Suspended','Member',NULL,'inactive')`;
  await admin`INSERT INTO app.membership_plans(id,organization_id,name,duration_months,price) VALUES
    (${id(60)},${atlas},'Atlas Monthly',1,250),
    (${id(61)},${rif},'Rif Monthly',1,250),
    (${id(62)},${suspendedOrg},'Suspended Monthly',1,250)`;
  await admin`INSERT INTO app.memberships(id,organization_id,site_id,customer_id,membership_plan_id,start_date,end_date) VALUES
    (${id(70)},${atlas},${atlasOne},${id(50)},${id(60)},'2026-10-01','2026-11-01'),
    (${id(71)},${atlas},${atlasTwo},${id(51)},${id(60)},'2026-10-01','2026-11-01'),
    (${id(72)},${rif},${rifOnly},${id(52)},${id(61)},'2026-10-01','2026-11-01'),
    (${id(73)},${suspendedOrg},${suspendedSite},${id(53)},${id(62)},'2026-10-01','2026-11-01')`;

  await admin.unsafe("INSERT INTO app.sites(id,organization_id,name) VALUES ('00000000-0000-4000-8000-000000000024', '00000000-0000-4000-8000-000000000001', 'Atlas Three')");
  await admin.unsafe("UPDATE app.customers SET created_at = '2026-01-01T00:00:00Z' WHERE organization_id = '00000000-0000-4000-8000-000000000001'");
  await admin.unsafe("INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES ('00000000-0000-4000-8000-000000000043', '00000000-0000-4000-8000-000000000001', '00000000-0000-4000-8000-000000000033', '00000000-0000-4000-8000-000000000021')");
  await admin.unsafe("INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,phone,email,status) VALUES ('00000000-0000-4000-8000-000000000055','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','Percent%Member','Literal','+212600000055',NULL,'active'), ('00000000-0000-4000-8000-000000000056','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','Under_score','Literal','+212600000056',NULL,'active')");
  await admin.unsafe("INSERT INTO app.customers(id,organization_id,site_id,first_name,last_name,email,status) VALUES ('00000000-0000-4000-8000-000000000057','00000000-0000-4000-8000-000000000001','00000000-0000-4000-8000-000000000024','EmailOnly','Literal','member-only-search@example.test','active')");

  database = new DatabaseService(
    new ConfigService({
      DATABASE_URL: 'postgresql://gymtrack_runtime@127.0.0.1:' + port + '/postgres?max=1',
    }),
  );
  const module = await Test.createTestingModule({
    controllers: [MembersController],
    providers: [
      SupabaseJwtGuard,
      { provide: SupabaseJwtService, useValue: { verify: verifyJwt } },
      { provide: MembersReadService, useValue: new MembersReadService(database) },
      { provide: MembersWriteService, useValue: new MembersWriteService(database) },
    ],
  }).compile();
  app = module.createNestApplication();
  await app.init();
}, 180000);

afterAll(async () => {
  if (app) await app.close();
  if (database) await database.onModuleDestroy();
  if (observer) await observer.end();
  if (admin) await admin.end();
  if (started) pgRun('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
  if (directory) rmSync(directory, { recursive: true, force: true });
});

describe('Member HTTP API through real restricted-role PostgreSQL', () => {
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
    await request(app.getHttpServer()).get('/members').set('X-Organization-Id', id(1))
      .expect(401).expect('Cache-Control', 'private, no-store');
    await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer invalid')
      .set('X-Organization-Id', id(1)).expect(401).expect('Cache-Control', 'private, no-store');
    await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .expect(400).expect('Cache-Control', 'private, no-store');
    await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', 'not-a-uuid').expect(400).expect('Cache-Control', 'private, no-store');
    await request(app.getHttpServer()).get('/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', [id(1), id(2)] as unknown as string)
      .expect(400).expect('Cache-Control', 'private, no-store');
    await api().get('/members/not-a-uuid').expect(400).expect('Cache-Control', 'private, no-store');
    await request(app.getHttpServer()).get('/v1/members').set('Authorization', 'Bearer owner')
      .set('X-Organization-Id', id(1)).expect(404);
  });

  it('scopes Owner and dual-organization Manager reads to the selected tenant', async () => {
    const owner = await api().get('/members').expect(200).expect('Cache-Control', 'private, no-store');
    const ownerIds = owner.body.items.map((item: { id: string }) => item.id);
    expect(ownerIds).toContain(id(50));
    expect(ownerIds).toContain(id(51));
    expect(ownerIds).not.toContain(id(52));
    expect(Object.keys(owner.body.items[0]).sort()).toEqual([
      'createdAt', 'email', 'firstName', 'id', 'lastName', 'organizationId',
      'phone', 'siteId', 'status', 'updatedAt',
    ]);

    const atlas = await api('manager', id(1)).get('/members').expect(200);
    expect(atlas.body.items.map((item: { id: string }) => item.id)).toEqual([id(50)]);
    const rif = await api('manager', id(2)).get('/members').expect(200);
    expect(rif.body.items.map((item: { id: string }) => item.id)).toEqual([id(52)]);
  });

  it('returns the same generic 404 for foreign-site, foreign-organization, and missing detail IDs', async () => {
    const detail = await api().get('/members/' + id(50)).expect(200);
    expect(Object.keys(detail.body).sort()).toEqual([
      'createdAt', 'email', 'firstName', 'id', 'lastName', 'organizationId',
      'phone', 'siteId', 'status', 'updatedAt',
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
    await api().get('/members?status=active&status=inactive').expect(400);
    await api().get('/members?q=Atlas&q=Rif').expect(400);
    await api().get('/members?unknown=value').expect(400);
    await api().get('/members?limit=0').expect(400);
    await api().get('/members?limit=101').expect(400);
    await api().get('/members?offset=-1').expect(400);
    await api().get('/members?offset=100001').expect(400);
  });

  it('searches first name literally, including SQL wildcards, and never searches email', async () => {
    const firstName = await api().get('/members?q=Atlas').expect(200);
    expect(firstName.body.items.map((item: { id: string }) => item.id)).toContain(id(50));
    const percent = await api().get('/members?q=%25').expect(200);
    expect(percent.body.items.map((item: { id: string }) => item.id)).toEqual([id(55)]);
    const underscore = await api().get('/members?q=%5F').expect(200);
    expect(underscore.body.items.map((item: { id: string }) => item.id)).toEqual([id(56)]);
    const storedPhone = await api().get('/members?q=600000001').expect(200);
    expect(storedPhone.body.items.map((item: { id: string }) => item.id)).toContain(id(50));
    const unnormalizedPhone = await api().get('/members?q=0600000001').expect(200);
    expect(unnormalizedPhone.body.items).toEqual([]);
    const lastName = await api().get('/members?q=Literal').expect(200);
    expect(lastName.body.items.map((item: { id: string }) => item.id)).toEqual([id(57), id(56), id(55)]);
    const blank = await api().get('/members?q=%20%20').expect(200);
    const unfiltered = await api().get('/members').expect(200);
    expect(blank.body.items.map((item: { id: string }) => item.id))
      .toEqual(unfiltered.body.items.map((item: { id: string }) => item.id));
    const emailOnly = await api().get('/members?q=member-only-search%40example.test').expect(200);
    expect(emailOnly.body.items).toEqual([]);
  });

  it('applies status and site filters under scope and returns limit+1 hasMore without total', async () => {
    const page = await api().get('/members?limit=1&offset=0').expect(200);
    expect(page.body).toMatchObject({ limit: 1, offset: 0, hasMore: true });
    const exhausted = await api().get('/members?limit=1&offset=100000').expect(200);
    expect(exhausted.body).toMatchObject({ items: [], limit: 1, offset: 100000, hasMore: false });
    expect(Object.hasOwn(page.body, 'total')).toBe(false);
    const ordered = await api().get('/members?limit=100').expect(200);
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
      'createdAt', 'email', 'firstName', 'id', 'lastName', 'organizationId',
      'phone', 'siteId', 'status', 'updatedAt',
    ]);
    expect(typeof first.body.createdAt).toBe('string');
    const second = await api().post('/members').send({
      siteId: id(20), firstName: '  Same  ', lastName: ' Member ', phone: '0612345678',
      email: ' Member@Example.TEST ',
    }).expect(201);
    expect(second.body.siteId).toBe(id(20));
    expect(second.body.id).not.toBe(first.body.id);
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
    await api().post('/members').send({
      siteId: id(20), firstName: 'Bad', lastName: 'Body', organizationId: id(2),
    }).expect(400);
    await api().post('/members').send({
      siteId: id(20), firstName: 'Bad', lastName: 'Body', id: id(99), createdAt: '2026-01-01T00:00:00Z',
    }).expect(400);
    await api().post('/members').send({ siteId: id(20) }).expect(400);
    await api().post('/members').send({ siteId: 'bad', firstName: 'Bad', lastName: 'UUID' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: ' ', lastName: 'Name' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: 'Name', lastName: 'Person', phone: '123' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: 'Name', lastName: 'Person', email: 'not-an-email' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: 'Name', lastName: 'Person', status: 'pending' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: 'Name', lastName: 'Person', notes: 'private' }).expect(400);
    await api().post('/members').send({ siteId: id(20), firstName: 'Name', lastName: 'Person', authUserId: id(11) }).expect(400);
    await api('manager').post('/members').send({
      siteId: id(24), firstName: 'Denied', lastName: 'Site',
    }).expect(403);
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
      'createdAt', 'email', 'firstName', 'id', 'lastName', 'organizationId',
      'phone', 'siteId', 'status', 'updatedAt',
    ]);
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
    await api('manager').get('/members').expect(200);
    await admin.unsafe("UPDATE app.staff_memberships SET revoked_at = now() WHERE id = '00000000-0000-4000-8000-000000000030'");
    await api('manager').get('/members').expect(403);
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
    }).then((response) => response, (error) => { throw error; });
    let waiting = false;
    try {
      for (let attempt = 0; attempt < 100; attempt += 1) {
        const rows = await observer.unsafe("SELECT count(*)::int AS count FROM pg_stat_activity WHERE usename = 'gymtrack_runtime' AND wait_event_type = 'Lock' AND wait_event = 'advisory'");
        if (Number(rows[0]?.count) > 0) { waiting = true; break; }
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
