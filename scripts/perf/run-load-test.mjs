import { closeSessionsSql, openSessionSql, sessionPlatformFixture } from '../db/session-platform-fixture.ts';
import { execFileSync, spawn } from 'node:child_process';
import { accessSync, closeSync, constants, existsSync, fstatSync, mkdirSync, mkdtempSync, openSync, readdirSync, readFileSync, realpathSync, rmSync, statSync } from 'node:fs';
import { createServer } from 'node:net';
import { tmpdir } from 'node:os';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { runLocalGit } from '../dev/local-git.mjs';
import { journeyEnvironment } from '../qa/journey-environment.mjs';
import {
  FIXTURE_PASSWORD,
  LOCAL_ADMIN_KEY,
  LOCAL_PUBLISHABLE_KEY,
  startLocalAuthServer,
} from '../../tests/e2e/member-permissions/local-auth-server.ts';
import {
  FIXTURE_IDENTITIES,
  JOURNEY_FIXTURES,
  JOURNEY_ORGANIZATIONS,
  JOURNEY_SITES,
  pgProgram,
} from '../../tests/e2e/member-permissions/local-harness.ts';

const root = realpathSync(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const LOAD_PLAN_ID = '00000000-0000-4000-8000-000000000701';
const LOAD_CASH_PIN = '1234';
const VALID_PROFILES = ['smoke', 'load', 'stress'];
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]']);
const FORBIDDEN_TARGET_SUFFIXES = ['.vercel.app', '.supabase.co'];
const ALLOWED_API_TELEMETRY_KEYS = [
  'GYMTRACK_TELEMETRY_MODE',
  'GRAFANA_LOCAL_OTLP_ENDPOINT',
  'GRAFANA_LOCAL_OTLP_HEADERS',
  'GYMTRACK_TELEMETRY_TRACE_SAMPLE_RATIO',
  'GYMTRACK_TELEMETRY_HEALTH_TRACE_SAMPLE_RATIO',
  'GYMTRACK_TELEMETRY_RELEASE',
];

const rawArgs = process.argv.slice(2);
const cliArgs = rawArgs[0] === '--' ? rawArgs.slice(1) : rawArgs;

const { values } = parseArgs({
  args: cliArgs,
  options: {
    profile: { type: 'string', default: 'smoke' },
    target: { type: 'string' },
    'env-file': { type: 'string' },
    members: { type: 'string', default: '250' },
  },
});

const profile = VALID_PROFILES.find(candidate => candidate === values.profile);
if (profile === undefined) {
  throw new Error(`Unsupported --profile ${values.profile}. Use smoke, load, or stress.`);
}

function checkoutEnvPath(filePath, optional) {
  const fromRoot = relative(root, filePath);
  if (!fromRoot || fromRoot === '..' || fromRoot.startsWith(`..${sep}`) || isAbsolute(fromRoot)) {
    throw new Error('--env-file must be inside the GymTrack checkout');
  }
  const segments = fromRoot.split(sep);
  const filename = segments.pop();
  let directory = root;
  for (const segment of segments) {
    const entry = readdirSync(directory, { withFileTypes: true }).find(item => item.name === segment);
    if (!entry?.isDirectory()) throw new Error('--env-file must use checkout directories without symlinks');
    directory = join(directory, entry.name);
  }
  const entry = readdirSync(directory, { withFileTypes: true }).find(item => item.name === filename);
  if (!entry && optional) return undefined;
  if (!entry) throw new Error('--env-file does not exist inside the GymTrack checkout');
  if (!entry.isFile()) throw new Error('--env-file must be a regular file without symlinks');
  return join(directory, entry.name);
}

function loadEnvFile(filePath, optional) {
  const checkoutPath = checkoutEnvPath(filePath, optional);
  if (!checkoutPath) return {};
  const fd = openSync(checkoutPath, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let content;
  try {
    if (!fstatSync(fd).isFile()) throw new Error('--env-file must be a regular file');
    content = readFileSync(fd, 'utf8');
  } finally {
    closeSync(fd);
  }
  const loaded = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    const val = line.slice(eq + 1).trim().replace(/^['"]|['"]$/g, '');
    if (key) loaded[key] = val;
  }
  return loaded;
}

function pickKeys(source, keys) {
  const result = {};
  for (const key of keys) {
    if (source[key] !== undefined && source[key] !== '') {
      result[key] = source[key];
    }
  }
  return result;
}

function pickPrefixes(source, prefixes) {
  const result = {};
  for (const [key, val] of Object.entries(source)) {
    if (val !== undefined && val !== '' && prefixes.some((prefix) => key.startsWith(prefix))) {
      result[key] = val;
    }
  }
  return result;
}

function isPrivateIpv4(host) {
  const parts = host.split('.');
  if (parts.length !== 4 || parts.some((p) => !/^\d+$/.test(p))) return false;
  const nums = parts.map(Number);
  if (nums.some((n) => n < 0 || n > 255)) return false;
  const [a, b] = nums;
  if (a === 127 || a === 10) return true;
  if (a === 172 && b >= 16 && b <= 31) return true;
  if (a === 192 && b === 168) return true;
  if (a === 100 && b >= 64 && b <= 127) return true;
  return false;
}

function assertSafeTargetUrl(rawUrl, allowHost) {
  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error(`Invalid target URL: ${rawUrl}`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error(`Unsupported target protocol: ${parsed.protocol}`);
  }
  const host = parsed.hostname.toLowerCase();
  if (FORBIDDEN_TARGET_SUFFIXES.some((suffix) => host.endsWith(suffix))) {
    throw new Error(`Refusing to load test hosted target ${host}. Use an isolated local or VM target.`);
  }
  const explicitAllowed = (allowHost || '').trim().toLowerCase();
  if (LOOPBACK_HOSTS.has(host) || isPrivateIpv4(host) || (explicitAllowed && host === explicitAllowed)) {
    return rawUrl;
  }
  throw new Error(
    `Refusing to load test non-local target ${host}. Only loopback and private VM IPs are allowed (or set GYMTRACK_LOAD_ALLOW_HOST).`,
  );
}

const envFilePath = values['env-file'] ? resolve(root, values['env-file']) : join(root, '.env.loadtest');
const fileEnv = loadEnvFile(envFilePath, values['env-file'] === undefined);
const mergedInput = { ...fileEnv, ...process.env };
const baseProcessEnv = journeyEnvironment(process.env);
delete baseProcessEnv.CI;

function gitSha(short) {
  const args = short ? ['rev-parse', '--short', 'HEAD'] : ['rev-parse', 'HEAD'];
  const result = runLocalGit(args, { cwd: root, encoding: 'utf8' });
  const sha = result.stdout?.trim();
  return result.status === 0 && /^[a-f0-9]{4,64}$/.test(sha) ? sha : short ? 'unknown' : 'local-loadtest';
}

function postgresExecutable(name) {
  const executable = pgProgram(name);
  if (!isAbsolute(executable)) throw new Error('GYMTRACK_TEST_PG_BIN must be an absolute directory');
  return executable;
}

function k6Executable() {
  const configured = process.env.GYMTRACK_K6_BIN;
  if (configured && !isAbsolute(configured)) throw new Error('GYMTRACK_K6_BIN must be an absolute executable path');
  const candidates = process.platform === 'win32'
    ? ['C:/Program Files/k6/k6.exe', 'C:/ProgramData/chocolatey/bin/k6.exe']
    : ['/usr/local/bin/k6', '/usr/bin/k6', '/bin/k6', '/opt/homebrew/bin/k6', '/snap/bin/k6'];
  for (const executable of configured ? [configured] : candidates) {
    try {
      accessSync(executable, constants.X_OK);
      if (statSync(executable).isFile()) return executable;
    } catch {
      continue;
    }
  }
  throw new Error('Install k6 in a standard location or set GYMTRACK_K6_BIN to its absolute executable path');
}

function freePort() {
  return new Promise((done, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      if (!address || typeof address === 'string') {
        server.close(() => reject(new Error('Could not allocate ephemeral port.')));
        return;
      }
      const port = address.port;
      server.close(() => done(port));
    });
  });
}

function runPsql(args) {
  const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^PG/i.test(k)));
  execFileSync(postgresExecutable('psql'), ['-X', '-v', 'ON_ERROR_STOP=1', ...args], {
    env: cleanEnv,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

function applyAllMigrations(adminDatabaseUrl) {
  const migrationsDir = join(root, 'supabase', 'migrations');
  const files = readdirSync(migrationsDir)
    .filter((name) => /^\d{14}_[a-z0-9_]+\.sql$/.test(name))
    .sort();
  if (files.length === 0) {
    throw new Error('No migrations were found to apply.');
  }
  runPsql([
    adminDatabaseUrl,
    '-c',
    `
      CREATE ROLE anon;
      CREATE ROLE authenticated;
      CREATE ROLE service_role;
      CREATE SCHEMA storage; CREATE TABLE storage.objects (id uuid PRIMARY KEY, bucket_id text NOT NULL);
      ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;
      CREATE SCHEMA auth;
      CREATE TABLE auth.users (id uuid PRIMARY KEY);
      ${sessionPlatformFixture}
      CREATE SCHEMA supabase_migrations;
      CREATE TABLE supabase_migrations.schema_migrations (version text PRIMARY KEY);
    `,
  ]);
  for (const file of files) {
    runPsql([adminDatabaseUrl, '-f', join(migrationsDir, file)]);
  }
  runPsql([adminDatabaseUrl, '-c', 'ALTER ROLE gymtrack_runtime LOGIN;']);
}

function seedLoadFixtures(adminDatabaseUrl, memberCount) {
  const sql = `
    INSERT INTO app.organizations(id, name, slug, status) VALUES
      ('${JOURNEY_ORGANIZATIONS.primary.id}', 'Load Atlas Primary', 'load-atlas-primary', 'active'),
      ('${JOURNEY_ORGANIZATIONS.secondary.id}', 'Load Atlas Secondary', 'load-atlas-secondary', 'active')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO app.sites(id, organization_id, name) VALUES
      ('${JOURNEY_SITES.primary.id}', '${JOURNEY_ORGANIZATIONS.primary.id}', 'Load Primary One'),
      ('${JOURNEY_SITES.foreign.id}', '${JOURNEY_ORGANIZATIONS.secondary.id}', 'Load Foreign One')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO auth.users(id) VALUES
      ('${JOURNEY_FIXTURES.owner.userId}'),
      ('${JOURNEY_FIXTURES.manager.userId}')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO app.staff_memberships(id, organization_id, auth_user_id, role, custom_role_id) VALUES
      ('${JOURNEY_FIXTURES.owner.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}', '${JOURNEY_FIXTURES.owner.userId}', 'owner', NULL),
      ('${JOURNEY_FIXTURES.manager.staffMembershipId}', '${JOURNEY_ORGANIZATIONS.primary.id}', '${JOURNEY_FIXTURES.manager.userId}', 'manager', NULL)
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO app.site_assignments(id, organization_id, staff_membership_id, site_id) VALUES
      ('00000000-0000-4000-8000-000000000520', '${JOURNEY_ORGANIZATIONS.primary.id}', '${JOURNEY_FIXTURES.owner.staffMembershipId}', '${JOURNEY_SITES.primary.id}'),
      ('00000000-0000-4000-8000-000000000521', '${JOURNEY_ORGANIZATIONS.primary.id}', '${JOURNEY_FIXTURES.manager.staffMembershipId}', '${JOURNEY_SITES.primary.id}')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO app.membership_plans(id, organization_id, name, duration_months, price, currency, is_active, calendar_rule_id) VALUES
      ('${LOAD_PLAN_ID}', '${JOURNEY_ORGANIZATIONS.primary.id}', 'Monthly Standard', 1, 250.00, 'MAD', true, 'calendar_anniversary_v1')
    ON CONFLICT (id) DO NOTHING;

    INSERT INTO app.customers(organization_id, site_id, first_name, last_name, phone, status)
    SELECT
      '${JOURNEY_ORGANIZATIONS.primary.id}',
      '${JOURNEY_SITES.primary.id}',
      'Load',
      'Seed' || g,
      '+2126' || lpad((10000000 + g)::text, 8, '0'),
      'active'
    FROM generate_series(1, ${memberCount}) AS g;
    ANALYZE app.customers;
  `;
  runPsql([adminDatabaseUrl, '-c', sql]);
}

async function stopChild(child, timeoutMs = 5_000) {
  if (child.exitCode !== null || child.signalCode !== null) return;
  await new Promise((done) => {
    const timer = setTimeout(() => {
      try { child.kill('SIGKILL'); } catch {}
      done();
    }, timeoutMs);
    child.once('close', () => {
      clearTimeout(timer);
      done();
    });
    try {
      child.kill('SIGTERM');
    } catch {
      clearTimeout(timer);
      done();
    }
  });
}

async function waitForHealth(url, child, getLogs, timeoutMs = 45_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (child.exitCode !== null || child.signalCode !== null) {
      throw new Error(`API exited before becoming ready (code=${child.exitCode}, signal=${child.signalCode}):\n${getLogs()}`);
    }
    try {
      const res = await fetch(url);
      if (res.ok) return;
    } catch {}
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Timed out waiting for ${url}:\n${getLogs()}`);
}

async function configureOwnerCashPin(apiUrl, ownerToken) {
  const headers = {
    Authorization: `Bearer ${ownerToken}`,
    'x-organization-id': JOURNEY_ORGANIZATIONS.primary.id,
    'Content-Type': 'application/json',
  };
  const policyRes = await fetch(`${apiUrl}/payments/cash-pin-policy`, {
    method: 'PATCH',
    headers,
    body: JSON.stringify({ cashPinRequired: true }),
  });
  if (!policyRes.ok) {
    throw new Error(`Failed to enable cash PIN policy: ${policyRes.status}`);
  }
  const pinRes = await fetch(`${apiUrl}/payments/cash-code`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ pin: LOAD_CASH_PIN, password: FIXTURE_PASSWORD }),
  });
  if (!pinRes.ok) {
    throw new Error(`Failed to configure owner cash PIN: ${pinRes.status}`);
  }
}

function runK6(scriptPath, k6Overrides, reportPath, testId) {
  const scopedK6Env = {
    ...baseProcessEnv,
    ...pickPrefixes(mergedInput, ['K6_', 'GYMTRACK_LOAD_']),
    ...k6Overrides,
    K6_WEB_DASHBOARD: 'true',
    K6_WEB_DASHBOARD_PORT: '-1',
    K6_WEB_DASHBOARD_EXPORT: reportPath,
    K6_PROMETHEUS_RW_TREND_STATS: mergedInput.K6_PROMETHEUS_RW_TREND_STATS || 'p(50),p(95),p(99),max',
  };
  return new Promise((done, reject) => {
    const args = ['run', '--tag', `testid=${testId}`];
    if (scopedK6Env.K6_PROMETHEUS_RW_SERVER_URL) {
      args.push('-o', 'experimental-prometheus-rw');
    }
    args.push('--', scriptPath);
    const child = spawn(k6Executable(), args, {
      cwd: root,
      stdio: 'inherit',
      env: scopedK6Env,
    });
    child.once('error', reject);
    child.once('close', (code) => done(code ?? 1));
  });
}

async function main() {
  const timestamp = new Date().toISOString().replaceAll(':', '-');
  const artifactDir = join(root, '.cache/perf', `${timestamp}-${profile}`);
  mkdirSync(artifactDir, { recursive: true });
  const reportPath = join(artifactDir, 'report.html');
  const scriptPath = join(root, 'tests/performance', `${profile}.ts`);
  const testId = `${gitSha(true)}-${profile}-${Date.now()}`;
  const externalTarget = (values.target || mergedInput.GYMTRACK_LOAD_BASE_URL || '').trim();

  if (externalTarget) {
    const safeTarget = assertSafeTargetUrl(externalTarget, mergedInput.GYMTRACK_LOAD_ALLOW_HOST);
    const exitCode = await runK6(
      scriptPath,
      { GYMTRACK_LOAD_BASE_URL: safeTarget },
      reportPath,
      testId,
    );
    process.stdout.write(`Load report: ${reportPath}\n`);
    process.exitCode = exitCode;
    return;
  }

  const apiEntry = join(root, 'apps/api/dist/bundle/main.mjs');
  if (!existsSync(apiEntry)) {
    throw new Error('Missing apps/api/dist/bundle/main.mjs. Run `pnpm build:api` first.');
  }

  const memberCount = Math.max(10, Math.min(100_000, Math.trunc(Number(values.members) || 250)));
  const cleanups = [];
  try {
    const pgPort = await freePort();
    const apiPort = await freePort();
    const initdb = postgresExecutable('initdb');
    const pgCtl = postgresExecutable('pg_ctl');
    const pgDir = mkdtempSync(join(tmpdir(), 'gymtrack-load-pg-'));
    const dataDir = join(pgDir, 'data');

    execFileSync(initdb, ['-D', dataDir, '-U', 'postgres', '-A', 'trust', '--no-locale', '-E', 'UTF8'], {
      stdio: 'ignore',
    });
    execFileSync(pgCtl, [
      '-D', dataDir,
      '-l', join(pgDir, 'postgres.log'),
      '-o', `-h 127.0.0.1 -p ${pgPort} -c unix_socket_directories=`,
      '-w', 'start',
    ], { stdio: 'ignore' });
    cleanups.push(() => {
      try {
        execFileSync(pgCtl, ['-D', dataDir, '-m', 'fast', '-w', 'stop'], { stdio: 'ignore' });
      } catch {}
      rmSync(pgDir, { recursive: true, force: true });
    });

    const adminUrl = `postgresql://postgres@127.0.0.1:${pgPort}/postgres`;
    applyAllMigrations(adminUrl);
    seedLoadFixtures(adminUrl, memberCount);

    const auth = await startLocalAuthServer(FIXTURE_IDENTITIES, undefined, {
      open: (userId, sessionId) => runPsql([adminUrl, '-c', openSessionSql(userId, sessionId)]),
      close: (sessionIds) => runPsql([adminUrl, '-c', closeSessionsSql(sessionIds)]),
    });
    cleanups.push(() => auth.close());

    const apiEnv = {
      ...baseProcessEnv,
      ...pickKeys(mergedInput, ALLOWED_API_TELEMETRY_KEYS),
      PORT: String(apiPort),
      DATABASE_URL: `postgresql://gymtrack_runtime@127.0.0.1:${pgPort}/postgres`,
      SUPABASE_URL: auth.url,
      SUPABASE_PUBLISHABLE_KEY: LOCAL_PUBLISHABLE_KEY,
      SUPABASE_SECRET_KEY: LOCAL_ADMIN_KEY,
      CORS_ALLOWED_ORIGINS: 'http://127.0.0.1:5600',
      DEMO_REQUEST_TRUSTED_PROXY_HOPS: '0',
      RBAC_CUSTOM_ROLE_ACTIONS: '',
      OBSERVE_ENABLED: 'false',
      GYMTRACK_TELEMETRY_RELEASE: mergedInput.GYMTRACK_TELEMETRY_RELEASE || gitSha(false),
    };

    const apiChild = spawn(process.execPath, ['--', apiEntry], {
      cwd: root,
      env: apiEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let apiLogs = '';
    const appendLog = (chunk) => {
      apiLogs = (apiLogs + chunk.toString()).slice(-8192);
    };
    apiChild.stdout.on('data', appendLog);
    apiChild.stderr.on('data', appendLog);
    cleanups.push(() => stopChild(apiChild));

    const apiUrl = `http://127.0.0.1:${apiPort}`;
    await waitForHealth(`${apiUrl}/health/database`, apiChild, () => apiLogs);

    const ownerToken = auth.tokenFor(JOURNEY_FIXTURES.owner, 7200);
    const managerToken = auth.tokenFor(JOURNEY_FIXTURES.manager, 7200);
    await configureOwnerCashPin(apiUrl, ownerToken);

    const exitCode = await runK6(
      scriptPath,
      {
        GYMTRACK_LOAD_BASE_URL: apiUrl,
        GYMTRACK_LOAD_OWNER_TOKEN: ownerToken,
        GYMTRACK_LOAD_MANAGER_TOKEN: managerToken,
        GYMTRACK_LOAD_ORG_ID: JOURNEY_ORGANIZATIONS.primary.id,
        GYMTRACK_LOAD_FOREIGN_ORG_ID: JOURNEY_ORGANIZATIONS.secondary.id,
        GYMTRACK_LOAD_SITE_ID: JOURNEY_SITES.primary.id,
        GYMTRACK_LOAD_PLAN_ID: LOAD_PLAN_ID,
        GYMTRACK_LOAD_CASH_PIN: LOAD_CASH_PIN,
      },
      reportPath,
      testId,
    );
    process.stdout.write(`Load report: ${reportPath}\n`);
    process.exitCode = exitCode;
  } finally {
    for (const step of cleanups.reverse()) {
      await step();
    }
  }
}

await main();
