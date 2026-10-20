import { execFileSync, spawn } from 'node:child_process';
import { createRequire } from 'node:module';
import { mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

/**
 * The local acceptance stack for the Platform Admin application review journey
 * (GYM-77).
 *
 * The journey has to run against the *built* application, the real API and a
 * restricted runtime database, so this script owns the whole stack:
 *
 *   - a disposable PostgreSQL 17 cluster with the registered migrations and the
 *     synthetic identities the journey owns;
 *   - a local Auth provider, so the run owns an identity without a shared DEV
 *     Auth project;
 *   - the built API and the built web application;
 *   - the Playwright journey.
 *
 * Nothing here reaches a hosted service: the cluster is loopback only, the
 * Auth provider is in-process, and every identity and application is owned by
 * the run.
 */

const repo = new URL('../../', import.meta.url).pathname;
const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
const postgres = require('postgres');
const { startLocalAuthProvider } = await import(
  new URL('../../tests/e2e/support/local-auth-provider.ts', import.meta.url).href
);

const pgBin = process.env.GYMTRACK_TEST_PG_BIN ?? '/usr/lib/postgresql/17/bin';
const webPort = Number(process.env.QA_WEB_PORT ?? 3100);
const apiPort = Number(process.env.QA_API_PORT ?? 3101);
const password = 'local-acceptance-password';

const identities = [
  { subject: '00000000-0000-4000-8000-00000000a001', email: 'platform-admin@example.invalid', admin: true },
  { subject: '00000000-0000-4000-8000-00000000a002', email: 'second-platform-admin@example.invalid', admin: true },
  { subject: '00000000-0000-4000-8000-00000000a003', email: 'ordinary-user@example.invalid', admin: false },
];

function run(command, args, options = {}) {
  return String(
    execFileSync(command, args, {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'pipe'],
      ...options,
    }),
  ).trim();
}

async function freePort() {
  const net = await import('node:net');
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}

async function waitForHttp(url, timeoutMs = 60000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const response = await fetch(url);
      if (response.status < 500) return true;
    } catch {
      // The server is not up yet.
    }
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
  throw new Error(`Timed out waiting for ${url}.`);
}

const cluster = mkdtempSync(join(tmpdir(), 'gymtrack-admin-journey-'));
const apiPidFile = join(cluster, 'api.pid');
const port = await freePort();
const started = [];
let provider;

function cleanup() {
  for (const child of started) {
    if (child.exitCode === null) child.kill('SIGTERM');
  }
  try {
    execFileSync(join(pgBin, 'pg_ctl'), ['-D', join(cluster, 'data'), '-m', 'immediate', 'stop'], {
      stdio: 'ignore',
    });
  } catch {
    // The cluster may already be stopped.
  }
  rmSync(cluster, { recursive: true, force: true });
}

try {
  // 1. The disposable database with the registered migrations.
  run(join(pgBin, 'initdb'), [
    '-D', join(cluster, 'data'), '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8',
  ]);
  run(join(pgBin, 'pg_ctl'), [
    '-D', join(cluster, 'data'), '-l', join(cluster, 'server.log'),
    '-o', `-h 127.0.0.1 -p ${port} -k ${cluster}`, '-w', 'start',
  ]);

  const admin = postgres({
    host: '127.0.0.1', port, database: 'postgres', user: 'postgres', max: 1, onnotice: () => {},
  });
  await admin.unsafe(
    `CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
     CREATE SCHEMA auth; CREATE TABLE auth.users(id uuid PRIMARY KEY);
     CREATE SCHEMA supabase_migrations;
     CREATE TABLE supabase_migrations.schema_migrations(version text PRIMARY KEY);`,
  );
  const migrations = join(repo, 'supabase/migrations');
  for (const name of readdirSync(migrations).filter((entry) => entry.endsWith('.sql')).sort()) {
    await admin.unsafe(readFileSync(join(migrations, name), 'utf8'));
    await admin`INSERT INTO supabase_migrations.schema_migrations VALUES (${name.slice(0, 14)})`;
  }
  await admin`ALTER ROLE gymtrack_runtime LOGIN`;
  for (const identity of identities) {
    await admin`INSERT INTO auth.users VALUES (${identity.subject})`;
    if (identity.admin) {
      await admin`INSERT INTO private.platform_admins(auth_user_id) VALUES (${identity.subject})`;
    }
  }
  await admin.end({ timeout: 5 });

  // 2. The local Auth provider.
  provider = await startLocalAuthProvider(
    identities.map(({ subject, email }) => ({ subject, email })),
  );

  const env = {
    ...process.env,
    E2E_ENVIRONMENT: 'local',
    // The script owns the servers, so the journey can also observe a stopped API.
    E2E_START_SERVERS: '0',
    E2E_WEB_BASE_URL: `http://127.0.0.1:${webPort}`,
    E2E_API_BASE_URL: `http://127.0.0.1:${apiPort}`,
    E2E_TIMEOUT_MS: '60000',
    E2E_SUPABASE_URL: provider.url,
    E2E_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_acceptance',
    E2E_ADMIN_EMAIL: identities[0].email,
    E2E_ADMIN_PASSWORD: password,
    E2E_ADMIN_SUBJECT: identities[0].subject,
    E2E_SECOND_ADMIN_EMAIL: identities[1].email,
    E2E_NON_ADMIN_EMAIL: identities[2].email,
    E2E_API_PID_FILE: apiPidFile,
    NEXT_PUBLIC_SUPABASE_URL: provider.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_acceptance',
    NEXT_PUBLIC_API_URL: `http://127.0.0.1:${apiPort}`,
    GYMTRACK_API_PROTECTION_BYPASS_SECRET: 'local-acceptance-bypass',
    SUPABASE_URL: provider.url,
    SUPABASE_PUBLISHABLE_KEY: 'sb_publishable_local_acceptance',
    DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${port}/postgres?max=1`,
    DEMO_REQUEST_TRUSTED_PROXY_HOPS: '1',
    PORT: String(apiPort),
    CORS_ALLOWED_ORIGINS: `http://127.0.0.1:${webPort}`,
  };

  // 3. The built application. The web build inlines the public values, so the
  //    build and the run share them.
  run('pnpm', ['build:api'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });
  run('pnpm', ['build:web'], { cwd: repo, env, stdio: ['ignore', 'pipe', 'pipe'] });

  // 4. The API and the web application.
  const api = spawn('node', ['apps/api/dist/main.js'], { cwd: repo, env, stdio: 'inherit' });
  started.push(api);
  writeFileSync(apiPidFile, String(api.pid ?? ''));
  await waitForHttp(`http://127.0.0.1:${apiPort}/health`);

  const web = spawn(
    'node',
    ['apps/web/node_modules/next/dist/bin/next', 'start', 'apps/web', '--hostname', '127.0.0.1', '--port', String(webPort)],
    { cwd: repo, env, stdio: 'inherit' },
  );
  started.push(web);
  await waitForHttp(`http://127.0.0.1:${webPort}/login`);

  // 5. The journey.
  const child = spawn(
    'pnpm',
    [
      'exec', 'playwright', 'test', 'tests/e2e/admin-applications.spec.ts',
      '--project=chromium-desktop',
      ...(process.env.E2E_JOURNEY_ARGS ? process.env.E2E_JOURNEY_ARGS.split(' ') : []),
    ],
    { cwd: repo, env, stdio: 'inherit' },
  );
  started.push(child);
  process.exitCode = await new Promise((resolve) => {
    child.once('exit', (value) => resolve(value ?? 1));
  });
} finally {
  if (provider) await provider.close();
  cleanup();
}
