import { ConfigService } from '@nestjs/config';
import { sql } from 'drizzle-orm';
import postgres from 'postgres';
import { readFileSync, readdirSync } from 'node:fs';
import { DatabaseService } from '../src/database/database.service.js';
import { MeService } from '../src/me/me.service.js';
import { OrganizationsRepository } from '../src/organizations/organizations.repository.js';
import { OrganizationsService } from '../src/organizations/organizations.service.js';
import { SitesRepository } from '../src/sites/sites.repository.js';
import { SitesService } from '../src/sites/sites.service.js';

const socket = process.env.GYMTRACK_TEST_DATABASE_SOCKET;
if (!socket?.startsWith('/tmp/gymtrack-rls.')) {
  throw new Error(
    'Use scripts/db/test-isolated.sh; hosted targets are forbidden',
  );
}
const admin = postgres({
  host: socket,
  port: 55440,
  user: 'postgres',
  database: 'postgres',
  max: 1,
  onnotice: () => {},
});
const migrationDir = new URL('../../../supabase/migrations/', import.meta.url);
const { inspectCatalog, verifySnapshot, verifyLocalMigrations } = await import(
  new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href
);
const { pg16CreatorFixture } = await import(new URL('../../../scripts/db/verify-state.mjs', import.meta.url).href);
const id = (n: number) =>
  `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const atlas = id(1),
  rif = id(2);
const owner = id(10),
  manager = id(11),
  emptyManager = id(12),
  multi = id(13),
  rifOwner = id(14),
  revoked = id(15);
const platformOperator = id(16);
let database: DatabaseService;
let me: MeService;
let migrationClient: ReturnType<typeof postgres>;

beforeAll(async () => {
  await admin.unsafe(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE SCHEMA auth; CREATE TABLE auth.users (id uuid PRIMARY KEY);
    CREATE SCHEMA supabase_migrations; CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);`);
  await admin`CREATE ROLE gymtrack_migrator LOGIN NOSUPERUSER CREATEROLE NOCREATEDB NOBYPASSRLS`;
  await admin`GRANT USAGE ON SCHEMA supabase_migrations TO gymtrack_migrator`;
  await admin`GRANT SELECT ON supabase_migrations.schema_migrations TO gymtrack_migrator`;
  migrationClient = postgres({ host: '127.0.0.1', port: 55440, user: 'gymtrack_migrator', database: 'postgres', max: 1, onnotice: () => {} });
  verifyLocalMigrations();
  for (const name of readdirSync(migrationDir)
    .filter(
      (name) => name.endsWith('.sql') && !name.startsWith('20261001100914')
        && !name.startsWith('20261001134401'),
    )
    .sort()) {
    await admin.unsafe(readFileSync(new URL(name, migrationDir), 'utf8'));
    // The first historical Supabase observation already had RLS enabled.
    if (name.startsWith('20260928225500'))
      await admin`ALTER TABLE public.organizations ENABLE ROW LEVEL SECURITY`;
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
    await admin.unsafe(`DO $$ BEGIN
      IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='app_private') THEN
        GRANT USAGE ON SCHEMA app_private TO gymtrack_migrator;
      END IF;
      IF EXISTS (SELECT 1 FROM pg_namespace WHERE nspname='app') THEN
        GRANT USAGE ON SCHEMA app TO gymtrack_migrator;
      END IF;
    END $$`);
    const state = await migrationClient.begin('read only', (tx) => inspectCatalog(tx, pg16CreatorFixture));
    verifySnapshot('before', state, pg16CreatorFixture);
  }
  for (const user of [owner, manager, emptyManager, multi, rifOwner, revoked]) {
    await admin`INSERT INTO auth.users VALUES (${user})`;
  }
  await admin`INSERT INTO app.organizations (id,name,slug) VALUES (${atlas},'Atlas','atlas-test'),(${rif},'Rif','rif-test')`;
  await admin`INSERT INTO app.sites(id,organization_id,name) VALUES
    (${id(20)},${atlas},'Atlas One'),(${id(21)},${atlas},'Atlas Two'),(${id(22)},${rif},'Rif One')`;
  await admin`INSERT INTO app.staff_memberships(id,organization_id,auth_user_id,role,revoked_at) VALUES
    (${id(30)},${atlas},${owner},'owner',NULL), (${id(31)},${atlas},${manager},'manager',NULL),
    (${id(32)},${atlas},${emptyManager},'manager',NULL), (${id(33)},${atlas},${multi},'manager',NULL),
    (${id(34)},${rif},${multi},'manager',NULL), (${id(35)},${rif},${rifOwner},'owner',NULL),
    (${id(36)},${atlas},${revoked},'manager',now())`;
  await admin`INSERT INTO app.site_assignments(id,organization_id,staff_membership_id,site_id) VALUES
    (${id(40)},${atlas},${id(31)},${id(20)}), (${id(41)},${atlas},${id(33)},${id(21)}),
    (${id(42)},${rif},${id(34)},${id(22)}), (${id(43)},${atlas},${id(36)},${id(20)})`;
  const beforeRows = await admin`SELECT jsonb_build_object(
    'organizations', (SELECT jsonb_agg(o ORDER BY id) FROM app.organizations o),
    'sites', (SELECT jsonb_agg(s ORDER BY id) FROM app.sites s),
    'memberships', (SELECT jsonb_agg(m ORDER BY id) FROM app.staff_memberships m),
    'assignments', (SELECT jsonb_agg(a ORDER BY id) FROM app.site_assignments a)) AS rows`;
  // Prove table REVOKE also clears historical column-level grants.
  await admin`GRANT SELECT (id) ON app.sites TO anon`;
  const [server] = await admin`SELECT current_setting('server_version_num')::int AS version`;
  if (server.version < 160000) throw new Error('Real creator regression requires PostgreSQL 16+');
  const securityMigration = readFileSync(
    new URL('20261001100914_database_security_foundation.sql', migrationDir),
    'utf8',
  );
  const [identity] = await migrationClient`SELECT current_user, session_user`;
  expect(identity).toEqual({ current_user: 'gymtrack_migrator', session_user: 'gymtrack_migrator' });
  // Give the disposable creator temporary ownership needed by the reviewed
  // SQL. Restore the original owner immediately after the unchanged migration.
  await admin`ALTER SCHEMA app OWNER TO gymtrack_migrator`;
  await admin`ALTER SCHEMA app_private OWNER TO gymtrack_migrator`;
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO gymtrack_migrator;
    ALTER TABLE app.sites OWNER TO gymtrack_migrator;
    ALTER TABLE app.staff_memberships OWNER TO gymtrack_migrator;
    ALTER TABLE app.site_assignments OWNER TO gymtrack_migrator;`);
  await migrationClient.unsafe(securityMigration);
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO postgres;
    ALTER TABLE app.sites OWNER TO postgres;
    ALTER TABLE app.staff_memberships OWNER TO postgres;
    ALTER TABLE app.site_assignments OWNER TO postgres;
    ALTER SCHEMA app OWNER TO postgres; ALTER SCHEMA app_private OWNER TO postgres;`);
  await admin`GRANT USAGE ON SCHEMA app, app_private TO gymtrack_migrator`;
  await admin`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001100914')`;
  await admin`GRANT REFERENCES ON auth.users TO gymtrack_migrator`;
  await admin`ALTER SCHEMA app OWNER TO gymtrack_migrator`;
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO gymtrack_migrator;
    ALTER TABLE app.sites OWNER TO gymtrack_migrator;`);
  await migrationClient.unsafe(readFileSync(
    new URL('20261001134401_admin_metadata_crud.sql', migrationDir), 'utf8'));
  await admin.unsafe(`ALTER TABLE app.organizations OWNER TO postgres;
    ALTER TABLE app.sites OWNER TO postgres;
    ALTER SCHEMA app OWNER TO postgres;`);
  await admin`INSERT INTO supabase_migrations.schema_migrations VALUES ('20261001134401')`;
  const statuses = await admin`SELECT status FROM app.organizations ORDER BY id`;
  expect(statuses.map(row => row.status)).toEqual(['active', 'active']);
  const readCatalog = () => migrationClient.begin('read only', (tx) => inspectCatalog(tx, pg16CreatorFixture));
  const verifyAppliedCatalog = async () =>
    verifySnapshot('after', await readCatalog(), pg16CreatorFixture);
  await verifyAppliedCatalog();
  await admin`GRANT authenticated TO gymtrack_runtime`;
  await expect(verifyAppliedCatalog()).rejects.toThrow();
  await admin`REVOKE authenticated FROM gymtrack_runtime`;
  await admin`GRANT gymtrack_runtime TO anon`;
  await expect(verifyAppliedCatalog()).rejects.toThrow();
  await admin`REVOKE gymtrack_runtime FROM anon`;
  await verifyAppliedCatalog();
  const afterRows = await admin`SELECT jsonb_build_object(
    'organizations', (SELECT jsonb_agg(o ORDER BY id) FROM app.organizations o),
    'sites', (SELECT jsonb_agg(s ORDER BY id) FROM app.sites s),
    'memberships', (SELECT jsonb_agg(m ORDER BY id) FROM app.staff_memberships m),
    'assignments', (SELECT jsonb_agg(a ORDER BY id) FROM app.site_assignments a)) AS rows`;
  expect({ ...afterRows[0]?.rows, organizations: afterRows[0]?.rows?.organizations?.map((row: Record<string, unknown>) => {
    const { status: _status, ...original } = row;
    return original;
  }) }).toEqual(beforeRows[0]?.rows);
  // Isolated provisioning only; no password on this disposable loopback cluster.
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;
  const databaseUrl = `postgresql://gymtrack_runtime@127.0.0.1:55440/postgres?max=1`;
  database = new DatabaseService(
    new ConfigService({ DATABASE_URL: databaseUrl }),
  );
  me = new MeService(database);
  await admin`INSERT INTO auth.users(id) VALUES (${platformOperator})`;
  await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${platformOperator})`;
});

afterAll(async () => {
  if (database) await database.onModuleDestroy();
  if (migrationClient) await migrationClient.end();
  await admin.end();
});

it('uses the actual restricted login role and has effective RLS on every business table', async () => {
  const roles = await database.db.execute(
    sql`SELECT current_user, session_user`,
  );
  expect(roles[0]).toMatchObject({
    current_user: 'gymtrack_runtime',
    session_user: 'gymtrack_runtime',
  });
  expect(await database.checkReadiness()).toEqual({
    connection: 'available',
    runtimeRoleMatchesSessionUser: true,
    runtimeRoleIsExpected: true,
    runtimeRoleIsSuperuser: false,
    runtimeRoleBypassesRls: false,
    runtimeRoleOwnsBusinessTables: false,
    organizationsRlsActive: true,
    businessTablesRlsActive: true,
  });
});

it('owner reads all own sites and cannot read Rif through a direct query', async () => {
  const context = await me.getContext({ id: owner });
  expect(context.organizations.map((org) => org.name)).toEqual(['Atlas']);
  expect(context.organizations[0]?.sites.map((site) => site.name)).toEqual([
    'Atlas One',
    'Atlas Two',
  ]);
  await database.withIdentity(owner, async (tx) => {
    for (const table of [
      'organizations',
      'sites',
      'staff_memberships',
      'site_assignments',
    ]) {
      const column = table === 'organizations' ? 'id' : 'organization_id';
      expect(
        await tx.execute(
          sql`SELECT * FROM ${sql`app.${sql.identifier(table)}`} WHERE ${sql.identifier(column)} = ${rif}`,
        ),
      ).toHaveLength(0);
    }
  });
});

it('manager sees only assigned sites, and an unassigned manager retains organization context', async () => {
  expect(
    (await me.getContext({ id: manager })).organizations[0]?.sites.map(
      (site) => site.name,
    ),
  ).toEqual(['Atlas One']);
  expect((await me.getContext({ id: emptyManager })).organizations).toEqual([
    { id: atlas, name: 'Atlas', role: 'manager', sites: [] },
  ]);
});

it('direct manager queries cannot enumerate unassigned sites or other users memberships', async () => {
  await database.withIdentity(manager, async (tx) => {
    expect(
      (await tx.execute(sql`SELECT id FROM app.sites`)).map((row) => row['id']),
    ).toEqual([id(20)]);
    expect(
      (await tx.execute(sql`SELECT id FROM app.staff_memberships`)).map(
        (row) => row['id'],
      ),
    ).toEqual([id(31)]);
    expect(
      (await tx.execute(sql`SELECT id FROM app.site_assignments`)).map(
        (row) => row['id'],
      ),
    ).toEqual([id(40)]);
  });
});

it('enumerates multiple organizations and returns no access for absent/revoked membership', async () => {
  expect(
    (await me.getContext({ id: multi })).organizations.map((org) => [
      org.name,
      org.sites.length,
    ]),
  ).toEqual([
    ['Atlas', 1],
    ['Rif', 1],
  ]);
  expect((await me.getContext({ id: revoked })).organizations).toEqual([]);
  expect((await me.getContext({ id: id(999) })).organizations).toEqual([]);
});

it('missing identity denies all four tables, including after sequential requests on the same connection', async () => {
  const pids: unknown[] = [];
  for (const user of [owner, rifOwner]) {
    await database.withIdentity(user, async (tx) => {
      pids.push(
        (await tx.execute(sql`SELECT pg_backend_pid() AS pid`))[0]?.['pid'],
      );
      expect(
        (await tx.execute(sql`SELECT name FROM app.organizations`))[0]?.[
          'name'
        ],
      ).toBe(user === owner ? 'Atlas' : 'Rif');
    });
    for (const table of [
      'organizations',
      'sites',
      'staff_memberships',
      'site_assignments',
    ]) {
      expect(
        await database.db.execute(
          sql`SELECT * FROM ${sql`app.${sql.identifier(table)}`}`,
        ),
      ).toHaveLength(0);
    }
  }
  expect(pids[0]).toBe(pids[1]);
  await expect(
    database.withIdentity(owner, async () => {
      throw new Error('rollback');
    }),
  ).rejects.toThrow('rollback');
  expect(
    await database.db.execute(sql`SELECT * FROM app.organizations`),
  ).toHaveLength(0);
});

it('runtime denies writes without live admin eligibility and never permits delete or schema creation', async () => {
  await expect(database.withIdentityWrite(owner, tx => tx.execute(sql`
    INSERT INTO app.organizations(name, slug) VALUES ('Unauthorized', 'unauthorized')
  `))).rejects.toBeDefined();
  await expect(database.withIdentityWrite(owner, tx => tx.execute(sql`
    UPDATE app.organizations SET name='Unauthorized' WHERE id=${atlas}
  `))).rejects.toBeDefined();
  for (const table of [
    'organizations',
    'sites',
    'staff_memberships',
    'site_assignments',
  ]) {
    const relation = sql`app.${sql.identifier(table)}`;
    for (const query of [sql`DELETE FROM ${relation}`, sql`TRUNCATE ${relation}`]) {
      await expect(database.db.execute(query)).rejects.toMatchObject({
        cause: { code: '42501' },
      });
    }
  }
  await expect(
    database.db.execute(sql`CREATE TABLE app.forbidden(id int)`),
  ).rejects.toMatchObject({ cause: { code: '42501' } });
});

it('admin metadata writes use the restricted role and remain invisible to unrelated staff', async () => {
  const organizations = new OrganizationsService(database, new OrganizationsRepository());
  const sites = new SitesService(database, new OrganizationsRepository(), new SitesRepository());
  const created = await organizations.create(platformOperator, { name: 'New Gym', slug: 'new-gym' });
  expect(created?.status).toBe('provisioning');
  const newSite = await sites.create(platformOperator, created!.id, { name: 'Central' });
  expect(newSite?.organizationId).toBe(created!.id);
  expect(newSite?.timezone).toBe('Africa/Casablanca');
  expect((await organizations.findAll(platformOperator)).map(row => row.slug)).toContain('new-gym');
  await organizations.update(platformOperator, created!.id, { name: 'Updated Gym' });
  await sites.update(platformOperator, created!.id, newSite!.id, { name: 'Updated Central' });
  await expect(organizations.findById(owner, created!.id)).rejects.toMatchObject({ status: 404 });
  await expect(sites.findById(owner, created!.id, newSite!.id)).rejects.toMatchObject({ status: 404 });
  await admin`UPDATE private.platform_admins SET revoked_at=now() WHERE auth_user_id=${platformOperator}`;
  await expect(organizations.create(platformOperator, { name: 'Revoked', slug: 'revoked' }))
    .rejects.toBeDefined();
});

it('composite foreign keys still reject both types of cross-organization link', async () => {
  // The provisioning identity can write; runtime is denied even valid writes.
  for (const [membership, site] of [
    [id(31), id(22)],
    [id(35), id(20)],
  ]) {
    await expect(admin`INSERT INTO app.site_assignments(organization_id,staff_membership_id,site_id)
      VALUES (${atlas},${membership},${site})`).rejects.toMatchObject({
      code: '23503',
    });
  }
});

it('revoking an assignment or membership removes access on the next context read', async () => {
  await admin`UPDATE app.site_assignments SET revoked_at=now() WHERE id=${id(40)}`;
  expect(
    (await me.getContext({ id: manager })).organizations[0]?.sites,
  ).toEqual([]);
  await admin`UPDATE app.staff_memberships SET revoked_at=now() WHERE id=${id(31)}`;
  expect((await me.getContext({ id: manager })).organizations).toEqual([]);
  await database.withIdentity(manager, async (tx) => {
    expect(
      await tx.execute(sql`SELECT * FROM app.site_assignments`),
    ).toHaveLength(0);
  });
});

it('readiness fails closed when any table loses FORCE RLS', async () => {
  await admin`ALTER TABLE app.site_assignments NO FORCE ROW LEVEL SECURITY`;
  try {
    expect((await database.checkReadiness()).businessTablesRlsActive).toBe(
      false,
    );
  } finally {
    await admin`ALTER TABLE app.site_assignments FORCE ROW LEVEL SECURITY`;
  }
});
