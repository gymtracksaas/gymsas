import { ConfigService } from '@nestjs/config';
import { eq, and, sql } from 'drizzle-orm';
import postgres from 'postgres';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { DatabaseService } from '../src/database/database.service.js';
import { customers, memberships, membershipPlans } from '../src/database/schema/index.js';
import {
  assertCustomerPermission,
  customerPredicate,
  withCustomerRead,
  withCustomerWrite,
} from '../src/customer-domain/scope/customer-scope.js';
import { CustomerDomainError } from '../src/customer-domain/errors/customer-domain.error.js';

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
let database: DatabaseService;
let directory: string;
let port: number;
let started = false;

const readCustomers = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(customers);
const readPlans = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(membershipPlans);
const readMemberships = (tx: Parameters<Parameters<DatabaseService['withIdentity']>[1]>[0]) =>
  tx.select().from(memberships);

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

  database = new DatabaseService(
    new ConfigService({
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/postgres?max=1`,
    }),
  );
}, 180000);

afterAll(async () => {
  if (database) await database.onModuleDestroy();
  if (admin) await admin.end();
  if (started) pgRun('pg_ctl', ['-D', join(directory, 'data'), '-m', 'immediate', '-w', 'stop']);
  if (directory) rmSync(directory, { recursive: true, force: true });
});

it('connects as the real restricted runtime role, not a privileged one', async () => {
  const roles = await database.db.execute(sql`SELECT current_user, session_user`);
  expect(roles[0]).toMatchObject({
    current_user: 'gymtrack_runtime',
    session_user: 'gymtrack_runtime',
  });
  const [role] = await admin`SELECT rolsuper, rolbypassrls, rolcreaterole FROM pg_roles WHERE rolname='gymtrack_runtime'`;
  expect(role).toMatchObject({ rolsuper: false, rolbypassrls: false, rolcreaterole: false });
  const owners = await admin`SELECT count(*)::int AS count FROM pg_class c
    JOIN pg_namespace n ON n.oid=c.relnamespace
    WHERE n.nspname='app' AND c.relname IN ('customers','membership_plans','memberships')
      AND pg_has_role('gymtrack_runtime', c.relowner, 'MEMBER')`;
  expect(owners[0]?.count).toBe(0);
});

describe('dual organization identity', () => {
  it('builds a CustomerScope for the selected organization only', async () => {
    const seen: string[] = [];
    for (const [user, selected, expectedOrg] of [
      [dualUser, atlas, atlas],
      [dualUser, rif, rif],
    ] as const) {
      await withCustomerRead(
        database,
        { id: user },
        { organizationHeader: selected, resource: 'members' },
        async (_tx, scope) => {
          seen.push(scope.organizationId);
          expect(scope.organizationId).toBe(expectedOrg);
          expect(scope.role).toBe('manager');
          return undefined;
        },
      );
    }
    expect(seen).toEqual([atlas, rif]);
  });

  it('never returns the other organization rows under either selection', async () => {
    const atlasRows = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    // Atlas holds two customers: id(50) at the assigned site and id(54), also
    // inactive. The manager is assigned only atlasOne, so exactly one row.
    expect(atlasRows.map((row) => row.id)).toEqual([id(50)]);
    for (const row of atlasRows) expect(row.organizationId).toBe(atlas);

    const rifRows = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: rif, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rifRows.map((row) => row.id)).toEqual([id(52)]);
    for (const row of rifRows) expect(row.organizationId).toBe(rif);

    // This is why the explicit predicate is load-bearing rather than a duplicate
    // of RLS. RLS reasons about the authenticated user, not about the selected
    // organization, so a dual-organization identity legitimately passes RLS
    // for Rif rows. Only customerPredicate narrows to the selected scope.
    const rifVisibleUnderAtlas = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx) => tx.execute(sql`SELECT id FROM app.customers WHERE organization_id = ${rif}`),
    );
    expect(rifVisibleUnderAtlas.length).toBeGreaterThan(0);

    const narrowedByPredicate = await withCustomerRead(
      database,
      { id: dualUser },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        tx.execute(
          sql`SELECT id FROM app.customers
              WHERE organization_id = ${rif}
                AND ${customerPredicate(scope, customers)}`,
        ),
    );
    expect(narrowedByPredicate).toHaveLength(0);
  });
});

describe('platform admin only identity', () => {
  it('grants no customer-domain access even with the capability present', async () => {
    const [capability] = await admin`SELECT count(*)::int AS count
      FROM private.platform_admins WHERE auth_user_id = ${platformOnly} AND revoked_at IS NULL`;
    expect(capability?.count).toBe(1);

    const work = vi.fn();
    for (const resource of ['members', 'membership-plans', 'memberships'] as const) {
      await expect(
        withCustomerRead(
          database,
          { id: platformOnly },
          { organizationHeader: atlas, resource },
          work,
        ),
      ).rejects.toMatchObject({ status: 403 });
      await expect(
        withCustomerWrite(
          database,
          { id: platformOnly },
          { organizationHeader: atlas, resource },
          work,
        ),
      ).rejects.toMatchObject({ status: 403 });
    }
    expect(work).not.toHaveBeenCalled();
  });

  it('sees zero customer rows through a direct runtime query', async () => {
    await database.withIdentity(platformOnly, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
      expect(await readPlans(tx)).toHaveLength(0);
      expect(await readMemberships(tx)).toHaveLength(0);
    });
  });
});

describe('manager site scope', () => {
  it('permits the assigned site and denies the unassigned site', async () => {
    const rows = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rows.map((row) => row.siteId)).toEqual([atlasOne]);
    expect(rows.map((row) => row.id)).toEqual([id(50)]);

    await expect(
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members', siteId: atlasTwo },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });
  });

  it('sees nothing at all with zero assigned sites', async () => {
    const memberRows = await withCustomerRead(
      database,
      { id: zeroSiteManager },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(memberRows).toHaveLength(0);
    const membershipRows = await withCustomerRead(
      database,
      { id: zeroSiteManager },
      { organizationHeader: atlas, resource: 'memberships' },
      async (tx, scope) =>
        readMemberships(tx).where(customerPredicate(scope, memberships)),
    );
    expect(membershipRows).toHaveLength(0);
  });

  it('reads organization plans but cannot mutate them', async () => {
    const plans = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'membership-plans' },
      async (tx, scope) => readPlans(tx).where(customerPredicate(scope, membershipPlans)),
    );
    expect(plans.map((row) => row.id)).toEqual([id(60)]);

    await expect(
      withCustomerWrite(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'membership-plans' },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });

    // The denial is real at the database too, not only in application logic.
    // The failure must be asserted outside the transaction: once PostgreSQL
    // rejects a statement the transaction is aborted, so catching in place and
    // continuing would fail on the next statement instead.
    await expect(
      database.withIdentityWrite(atlasManager, (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (organization_id, name, description, duration_months, price, currency, is_active)
          VALUES (${atlas}, ${'Denied'}, ${null}, ${1}, ${'250.00'}, ${'MAD'}, ${true})
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    expect(
      await admin`SELECT count(*)::int AS count FROM app.membership_plans WHERE name = 'Denied'`,
    ).toEqual([{ count: 0 }]);
  });

  it('allows an owner to write a plan in their own organization', async () => {
    // The canonical SQL grants INSERT on named columns only, and PostgreSQL
    // rejects a statement that also names an ungranted column. Drizzle's typed
    // `.values()` helper always emits the full column list including the
    // generated id/created_at/updated_at, so the future services must issue an
    // explicit parameterized column list. That is exactly why this foundation
    // ships restricted write contracts instead of inferred insert models.
    const inserted = await withCustomerWrite(
      database,
      { id: atlasOwner },
      { organizationHeader: atlas, resource: 'membership-plans' },
      async (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (organization_id, name, description, duration_months, price, currency, is_active)
          VALUES (
            ${atlas}, ${'Atlas Annual'}, ${null}, ${12}, ${'2200.00'}, ${'MAD'}, ${true}
          )
          RETURNING id
        `),
    );
    expect(inserted).toHaveLength(1);
    const rows = await admin`SELECT organization_id FROM app.membership_plans
      WHERE id = ${inserted[0]!.id as string}`;
    expect(rows[0]?.organization_id).toBe(atlas);
  });

  it('cannot write through a full-column insert, proving the grant is real', async () => {
    await expect(
      database.withIdentityWrite(atlasOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.membership_plans
            (id, organization_id, name, description, duration_months, price,
             currency, is_active, created_at, updated_at)
          VALUES (default, ${atlas}, ${'Blocked'}, ${null}, ${1}, ${'250.00'},
                  ${'MAD'}, ${true}, default, default)
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
  });
});

describe('suspended and provisioning organizations', () => {
  it('keeps reads available under existing RLS', async () => {
    const rows = await withCustomerRead(
      database,
      { id: suspendedOwner },
      { organizationHeader: suspendedOrg, resource: 'members' },
      async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
    );
    expect(rows.map((row) => row.id)).toEqual([id(53)]);
  });

  it.each([suspendedOrg, provisioningOrg])(
    'denies writes for organization %s',
    async (organizationId) => {
      const userId = organizationId === suspendedOrg ? suspendedOwner : provisioningOwner;
      const resource = 'members' as const;
      await expect(
        withCustomerWrite(
          database,
          { id: userId },
          { organizationHeader: organizationId, resource },
          async () => undefined,
        ),
      ).rejects.toMatchObject({ status: 409 });
    },
  );

  it('blocks the write in the database as well, without a partial row', async () => {
    await expect(
      database.withIdentityWrite(suspendedOwner, (tx) =>
        tx.execute(sql`
          INSERT INTO app.customers
            (organization_id, site_id, first_name, last_name, phone, email, status)
          VALUES (${suspendedOrg}, ${suspendedSite}, ${'Nope'}, ${'Nope'}, ${null}, ${null}, ${'active'})
        `),
      ),
    ).rejects.toSatisfy((error: unknown) => {
      expectDatabaseCode(error, '42501');
      return true;
    });
    const rows = await admin`SELECT count(*)::int AS count FROM app.customers
      WHERE organization_id = ${suspendedOrg} AND first_name = 'Nope'`;
    expect(rows[0]?.count).toBe(0);
  });
});

describe('revocation takes effect on the next request', () => {
  it('denies a staff membership revoked before any request', async () => {
    const [membership] = await admin`SELECT revoked_at FROM app.staff_memberships
      WHERE auth_user_id = ${revokedManager} AND revoked_at IS NOT NULL`;
    expect(membership?.revoked_at).not.toBeNull();
    await expect(
      withCustomerRead(
        database,
        { id: revokedManager },
        { organizationHeader: atlas, resource: 'members' },
        async () => undefined,
      ),
    ).rejects.toMatchObject({ status: 403 });
    await database.withIdentity(revokedManager, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
    });
  });

  it('drops a site assignment on the next request after it is revoked', async () => {
    const read = () =>
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members' },
        async (tx, scope) => readCustomers(tx).where(customerPredicate(scope, customers)),
      );
    expect((await read()).map((row) => row.id)).toEqual([id(50)]);
    await admin`UPDATE app.site_assignments SET revoked_at = now() WHERE id = ${id(42)}`;
    expect(await read()).toHaveLength(0);
    // Also invisible directly, proving RLS and application scoping agree.
    await database.withIdentity(atlasManager, async (tx) => {
      expect(await readCustomers(tx)).toHaveLength(0);
    });
  });

  it('revokes staff access on the next request after revocation', async () => {
    const read = () =>
      withCustomerRead(
        database,
        { id: atlasManager },
        { organizationHeader: atlas, resource: 'members' },
        async (tx) => readCustomers(tx),
      );
    await admin`UPDATE app.staff_memberships SET revoked_at = now() WHERE id = ${id(33)}`;
    await expect(read()).rejects.toMatchObject({ status: 403 });
  });
});

describe('composed customer query predicates', () => {
  it('combines the predicate with a status filter without widening scope', async () => {
    const rows = await withCustomerRead(
      database,
      { id: atlasOwner },
      { organizationHeader: atlas, resource: 'members' },
      async (tx, scope) =>
        readCustomers(tx).where(
          and(
            customerPredicate(scope, customers),
            eq(customers.status, 'inactive'),
          ),
        ),
    );
    // Only the inactive Atlas member matches; the Rif and suspended rows are
    // excluded by the organization predicate even though they share the status.
    expect(rows.map((row) => row.id)).toEqual([id(54)]);
    for (const row of rows) expect(row.organizationId).toBe(atlas);
  });

  it('denies a cross-organization read with a generic forbidden, not not-found detail', async () => {
    const failure = await withCustomerRead(
      database,
      { id: atlasManager },
      { organizationHeader: atlas, resource: 'members', siteId: atlasTwo },
      async () => undefined,
    ).catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(CustomerDomainError);
    expect((failure as CustomerDomainError).getResponse()).toMatchObject({
      statusCode: 403,
      code: 'FORBIDDEN',
    });
    expect(() => assertCustomerPermission({
      organizationId: atlas,
      role: 'manager',
      siteIds: [atlasOne],
      organizationStatus: 'active',
    }, 'members', true, rifOnly)).toThrow(CustomerDomainError);
  });
});