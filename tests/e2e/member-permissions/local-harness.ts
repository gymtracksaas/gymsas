/**
 * Local database and API harness for the GYM-90 Member browser acceptance run.
 *
 * It stands up the real application pieces on loopback:
 *
 *  - a disposable PostgreSQL 17 cluster with every applied migration and
 *    synthetic fixtures for the custom roles GYM-90 binds,
 *  - the built NestJS API started as a real process with
 *    `RBAC_CUSTOM_ROLE_ACTIONS` set to the actions under test.
 *
 * The cluster is managed directly with the PostgreSQL binaries the repository
 * already requires (`GYMTRACK_TEST_PG_BIN`, defaulting to the PostgreSQL 17
 * path), so this harness stays independent of the Vitest-only test support
 * modules. No hosted credential, shared DEV database or service-role key is
 * involved.
 */
import { execFileSync, spawn, type ChildProcess } from 'node:child_process';
import { existsSync, mkdtempSync, readdirSync, rmSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { LOCAL_AUTH_URL, LOCAL_PUBLISHABLE_KEY, startLocalAuthServer, type LocalAuthServer } from './local-auth-server.ts';

export const LOCAL_API_PORT = 5601;
export const LOCAL_API_URL = `http://127.0.0.1:${LOCAL_API_PORT}`;
export const LOCAL_WEB_PORT = 5600;
export const LOCAL_WEB_URL = `http://127.0.0.1:${LOCAL_WEB_PORT}`;

const PG_BIN = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';

export type MemberFixture = {
  /** Auth user id, which is also the JWT subject. */
  userId: string;
  email: string;
  organizationId: string;
  siteId: string;
  /** Catalogue keys stored on the custom role. */
  storedPermissions: readonly string[];
  /** A member row at the assigned site, when the role has read access. */
  memberId?: string;
  /** Whether the persona gets a site assignment. */
  assigned: boolean;
};

export const MEMBER_FIXTURES = {
  readOnly: {
    userId: '00000000-0000-4000-8000-000000000201',
    email: 'gym90-readonly@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  createAndRead: {
    userId: '00000000-0000-4000-8000-000000000202',
    email: 'gym90-createread@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  updateAndRead: {
    userId: '00000000-0000-4000-8000-000000000203',
    email: 'gym90-updateread@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  combined: {
    userId: '00000000-0000-4000-8000-000000000204',
    email: 'gym90-combined@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000050',
    assigned: true,
  },
  writeOnly: {
    userId: '00000000-0000-4000-8000-000000000205',
    email: 'gym90-writeonly@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.create'],
    assigned: true,
  },
  zeroSites: {
    userId: '00000000-0000-4000-8000-000000000206',
    email: 'gym90-zerosites@example.test',
    organizationId: '00000000-0000-4000-8000-000000000001',
    siteId: '00000000-0000-4000-8000-000000000020',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    assigned: false,
  },
  suspended: {
    userId: '00000000-0000-4000-8000-000000000207',
    email: 'gym90-suspended@example.test',
    organizationId: '00000000-0000-4000-8000-000000000003',
    siteId: '00000000-0000-4000-8000-000000000023',
    storedPermissions: ['members.read', 'members.create', 'members.update'],
    memberId: '00000000-0000-4000-8000-000000000053',
    assigned: true,
  },
} as const satisfies Record<string, MemberFixture>;

export type MemberFixtureName = keyof typeof MEMBER_FIXTURES;

/** The email -> synthetic user id directory the local auth server resolves. */
export const FIXTURE_IDENTITIES: ReadonlyMap<string, string> = new Map(
  Object.values(MEMBER_FIXTURES).map((fixture) => [fixture.email, fixture.userId]),
);

export type LocalHarness = {
  /** The disposable database, as a superuser connection string. */
  adminDatabaseUrl: string;
  /** Run a statement as the database superuser (fixture administration only). */
  adminSql: (statement: string) => void;
  stop: () => Promise<void>;
};

export type MemberAcceptanceHarness = {
  /** The local auth fixture, for minting a token in a direct API check. */
  auth: LocalAuthServer;
  /** The disposable database, API and web server. */
  harness: LocalHarness;
  stop: () => Promise<void>;
};

/**
 * Start everything a Member acceptance spec needs: the local auth server, the
 * disposable database with its fixtures, the API and the web application.
 *
 * The specs share this so the lifecycle is described once.
 */
export async function startMemberAcceptanceHarness(
  activatedActions: readonly string[],
): Promise<MemberAcceptanceHarness> {
  const auth = await startLocalAuthServer(FIXTURE_IDENTITIES);
  const harness = await startLocalMemberHarness(activatedActions, { withWeb: true });
  return {
    auth,
    harness,
    stop: async () => {
      await harness.stop();
      await auth.close();
    },
  };
}

export async function startLocalMemberHarness(
  activatedActions: readonly string[],
  options: { withWeb?: boolean } = {},
): Promise<LocalHarness> {
  const cluster = await startDisposableCluster();
  const adminDatabaseUrl = `postgresql://postgres@127.0.0.1:${cluster.port}/postgres`;
  const adminSql = (statement: string): void => {
    runSql(adminDatabaseUrl, statement);
  };

  applyMigrations(adminDatabaseUrl);
  seedFixtures(adminDatabaseUrl);

  const api = await startApiProcess(cluster.port, activatedActions);
  await waitForApi();

  const web = options.withWeb ? await startWebProcess() : undefined;
  if (web) await waitForWeb();

  return {
    adminDatabaseUrl,
    adminSql,
    stop: async () => {
      web?.kill('SIGTERM');
      api.kill('SIGTERM');
      await new Promise((resolve) => setTimeout(resolve, 250));
      stopDisposableCluster(cluster);
    },
  };
}

type DisposableCluster = { directory: string; port: number };

async function startDisposableCluster(): Promise<DisposableCluster> {
  for (const program of ['initdb', 'pg_ctl']) {
    if (!existsSync(join(PG_BIN, program))) {
      throw new Error(
        `PostgreSQL binaries are unavailable at ${PG_BIN}; the browser acceptance run needs a disposable cluster.`,
      );
    }
  }
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-gym90-'));
  const port = await freePort();
  execFileSync(join(PG_BIN, 'initdb'), [
    '-D',
    join(directory, 'data'),
    '-U',
    'postgres',
    '-A',
    'trust',
    '--no-locale',
    '-E',
    'UTF8',
  ], { stdio: 'ignore' });
  execFileSync(join(PG_BIN, 'pg_ctl'), [
    '-D',
    join(directory, 'data'),
    '-l',
    join(directory, 'server.log'),
    '-o',
    `-h 127.0.0.1 -p ${port} -k ${directory}`,
    '-w',
    'start',
  ], { stdio: 'ignore' });
  return { directory, port };
}

function stopDisposableCluster(cluster: DisposableCluster): void {
  try {
    execFileSync(join(PG_BIN, 'pg_ctl'), [
      '-D',
      join(cluster.directory, 'data'),
      '-m',
      'immediate',
      '-w',
      'stop',
    ], { stdio: 'ignore' });
  } catch {
    // The cluster is disposable; a failed stop must not mask the test result.
  }
  rmSync(cluster.directory, { recursive: true, force: true });
}

async function freePort(): Promise<number> {
  const server = createServer();
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : 55460;
  await new Promise<void>((resolve, reject) =>
    server.close((error) => (error ? reject(error) : resolve())),
  );
  return port;
}

/** Apply every registered migration, in order, to the disposable cluster. */
function applyMigrations(adminDatabaseUrl: string): void {
  const directory = join(process.cwd(), 'supabase', 'migrations');
  const files = readdirSync(directory)
    .filter((name) => /^\d{14}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (files.length === 0) throw new Error('No migrations were found to apply.');
  runSql(
    adminDatabaseUrl,
    `
      CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
      CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
      CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);
    `,
  );
  for (const name of files) {
    // The migrations manage their own transaction, so each file is applied as
    // a single script.
    execFileSync(join(PG_BIN, 'psql'), [
      adminDatabaseUrl,
      '-v',
      'ON_ERROR_STOP=1',
      '-f',
      join(directory, name),
    ], { stdio: 'pipe' });
  }
  // The migrations create the runtime role without LOGIN; the API connects as
  // it, exactly as the restricted runtime does in a real deployment.
  runSql(adminDatabaseUrl, 'ALTER ROLE gymtrack_runtime LOGIN');
}

/** Seed the synthetic organizations, sites, roles, memberships and members. */
function seedFixtures(adminDatabaseUrl: string): void {
  const statements: string[] = [
    `
      INSERT INTO app.organizations(id, name, slug, status) VALUES
        ('00000000-0000-4000-8000-000000000001', 'Gymtrack Atlas', 'gym90-atlas', 'active'),
        ('00000000-0000-4000-8000-000000000003', 'Gymtrack Suspended', 'gym90-suspended', 'suspended');
      INSERT INTO app.sites(id, organization_id, name) VALUES
        ('00000000-0000-4000-8000-000000000020', '00000000-0000-4000-8000-000000000001', 'Atlas One'),
        ('00000000-0000-4000-8000-000000000021', '00000000-0000-4000-8000-000000000001', 'Atlas Two'),
        ('00000000-0000-4000-8000-000000000023', '00000000-0000-4000-8000-000000000003', 'Suspended Site');
    `,
  ];

  let roleCounter = 300;
  let membershipCounter = 400;
  let assignmentCounter = 500;
  for (const fixture of Object.values(MEMBER_FIXTURES)) {
    const roleNumber = roleCounter++;
    const roleId = `00000000-0000-4000-8000-${String(roleNumber).padStart(12, '0')}`;
    statements.push(`
      INSERT INTO auth.users(id) VALUES ('${fixture.userId}');
      INSERT INTO app.staff_roles(id, organization_id, name, catalog_version)
        VALUES ('${roleId}', '${fixture.organizationId}', 'GYM-90 role ${roleNumber}', 1);
    `);
    for (const key of fixture.storedPermissions) {
      statements.push(`
        INSERT INTO app.staff_role_permissions(staff_role_id, permission_key)
          VALUES ('${roleId}', '${key}');
      `);
    }
    const membershipId = `00000000-0000-4000-8000-${String(membershipCounter++).padStart(12, '0')}`;
    statements.push(`
      INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id)
        VALUES ('${membershipId}', '${fixture.organizationId}', '${fixture.userId}', NULL, '${roleId}');
    `);
    if (fixture.assigned) {
      statements.push(`
        INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id)
          VALUES ('00000000-0000-4000-8000-${String(assignmentCounter++).padStart(12, '0')}',
                  '${fixture.organizationId}', '${membershipId}', '${fixture.siteId}');
      `);
    }
  }

  // A member row at each assigned site, so reads have something to show.
  statements.push(`
    INSERT INTO app.customers(id, organization_id, site_id, first_name, last_name, phone, status) VALUES
      ('00000000-0000-4000-8000-000000000050', '00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000020', 'Atlas', 'One', '+212600000001', 'active'),
      ('00000000-0000-4000-8000-000000000051', '00000000-0000-4000-8000-000000000001',
       '00000000-0000-4000-8000-000000000021', 'Atlas', 'Two', '+212600000002', 'active'),
      ('00000000-0000-4000-8000-000000000053', '00000000-0000-4000-8000-000000000003',
       '00000000-0000-4000-8000-000000000023', 'Suspended', 'Member', NULL, 'inactive');
  `);

  for (const statement of statements) runSql(adminDatabaseUrl, statement);
}

/** Run one statement as the database superuser. */
function runSql(adminDatabaseUrl: string, statement: string): void {
  execFileSync(join(PG_BIN, 'psql'), [
    adminDatabaseUrl,
    '-v',
    'ON_ERROR_STOP=1',
    '-c',
    statement,
  ], { stdio: 'pipe' });
}

async function startApiProcess(
  databasePort: number,
  activatedActions: readonly string[],
): Promise<ChildProcess> {
  const entry = join(process.cwd(), 'apps/api/dist/main.js');
  if (!existsSync(entry)) {
    throw new Error(
      'The API build is missing. Run `pnpm build:api` before the browser acceptance run.',
    );
  }
  const child = spawn(process.execPath, [entry], {
    env: {
      ...process.env,
      NODE_ENV: 'production',
      PORT: String(LOCAL_API_PORT),
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${databasePort}/postgres?max=1`,
      SUPABASE_URL: LOCAL_AUTH_URL,
      SUPABASE_PUBLISHABLE_KEY: LOCAL_PUBLISHABLE_KEY,
      CORS_ALLOWED_ORIGINS: LOCAL_WEB_URL,
      RBAC_CUSTOM_ROLE_ACTIONS: activatedActions.join(','),
      DEMO_REQUEST_TRUSTED_PROXY_HOPS: '0',
    },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  child.stdout?.on('data', () => undefined);
  child.stderr?.on('data', () => undefined);
  return child;
}

async function waitForApi(): Promise<void> {
  const deadline = Date.now() + 60_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${LOCAL_API_URL}/health`);
      if (response.ok) return;
    } catch {
      // The API is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('The local API did not become healthy in time.');
}

/**
 * Start the built web application against the local API and auth server.
 *
 * The web build inlines `NEXT_PUBLIC_*` into the browser bundle, so it must
 * have been built against the same local origins this harness serves. The
 * runner script performs that build with exactly these values.
 */
async function startWebProcess(): Promise<ChildProcess> {
  const entry = join(
    process.cwd(),
    'apps/web/node_modules/next/dist/bin/next',
  );
  if (!existsSync(entry)) {
    throw new Error('The web application is not installed.');
  }
  const child = spawn(
    process.execPath,
    [entry, 'start', 'apps/web', '--hostname', '127.0.0.1', '--port', String(LOCAL_WEB_PORT)],
    {
      env: {
        ...process.env,
        NODE_ENV: 'production',
        NEXT_PUBLIC_API_URL: LOCAL_API_URL,
        NEXT_PUBLIC_SUPABASE_URL: LOCAL_AUTH_URL,
        NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: LOCAL_PUBLISHABLE_KEY,
        GYMTRACK_API_PROTECTION_BYPASS_SECRET: '',
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    },
  );
  child.stdout?.on('data', () => undefined);
  child.stderr?.on('data', () => undefined);
  return child;
}

async function waitForWeb(): Promise<void> {
  const deadline = Date.now() + 90_000;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(`${LOCAL_WEB_URL}/login`);
      if (response.ok) return;
    } catch {
      // The web server is still starting.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error('The local web server did not become ready in time.');
}
