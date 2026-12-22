import { spawnSync, spawn } from 'node:child_process';
import { lstatSync, readFileSync } from 'node:fs';
import { parseEnv } from 'node:util';
import targets from '../../docs/environments.json' with { type: 'json' };

const { dev } = targets;
const cloud = ['--domain=https://app.infisical.com/api', '--silent', '--telemetry=false'];
const system = ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA'];
const appDir = (app) => new URL(`../../apps/${app}/`, import.meta.url);

function validDatabase(value) {
  if (!URL.canParse(value)) return false;
  const db = new URL(value);
  return ['postgres:', 'postgresql:'].includes(db.protocol)
    && db.username === `gymtrack_runtime.${dev.projectRef}` && db.password
    && db.host === `${dev.poolerHost}:6543` && db.pathname === '/postgres'
    && db.search === '?sslmode=require' && !db.hash;
}

export function runtimeEnv(app, rows, parent) {
  const example = readFileSync(new URL('.env.example', appDir(app)), 'utf8');
  const allowed = new Set(Object.keys(parseEnv(example)).filter((key) =>
    app === 'web' ? key.startsWith('NEXT_PUBLIC_') || ['DEMO_REQUEST_RELAY_SECRET', 'DEMO_REQUEST_TRUSTED_PROXY_HOPS', 'GYMTRACK_TRACE_SIGNING_KEY'].includes(key) : !key.startsWith('GRAFANA_PROD_')));
  const env = Object.fromEntries(system.filter((key) => parent[key] !== undefined).map((key) => [key, parent[key]]));
  if (!Array.isArray(rows)) throw new Error('Invalid DEV export');
  const listed = rows.filter((row) => allowed.has(row?.key));
  const skipped = rows.filter((row) => !listed.includes(row)).map((row) => String(row?.key).replace(/\W/g, '?'));
  if (skipped.length) console.warn(`Skipped DEV /${app} names missing from apps/${app}/.env.example: ${skipped.join(', ')}`);
  for (const row of listed) {
    if (!allowed.delete(row.key) || typeof row.value !== 'string' || row.secretValueHidden || row.value.includes('\0')) {
      throw new Error(`Duplicate or unreadable entry in DEV /${app}: ${row.key}`);
    }
    env[row.key] = row.value;
  }
  const valid = app === 'api'
    ? validDatabase(env.DATABASE_URL) && env.SUPABASE_URL === dev.apiUrl && env.SUPABASE_PUBLISHABLE_KEY?.trim()
      && env.PORT === '3001' && env.CORS_ALLOWED_ORIGINS?.split(',').some((origin) => origin.trim() === 'http://localhost:3000')
    : env.NEXT_PUBLIC_SUPABASE_URL === dev.apiUrl && env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()
      && env.NEXT_PUBLIC_API_URL === 'http://localhost:3001';
  if (!valid) throw new Error(`Missing or unsafe DEV /${app} settings. Check README.md and docs/environments.json.`);
  if (app === 'api') {
    delete env.OBSERVE_APP_KEY;
    delete env.OBSERVE_APP_SECRET;
    if (env.OBSERVE_ENABLED === 'true' && !(env.OBSERVE_LOCAL_APP_KEY?.trim() && env.OBSERVE_LOCAL_APP_SECRET?.trim())) {
      env.OBSERVE_ENABLED = 'false';
      console.warn('Observe disabled for local DEV. Local credentials are missing.');
    }
  }
  return env;
}

export function cliEnv(parent, run = spawnSync) {
  if (parent.INFISICAL_TOKEN || !parent.INFISICAL_UNIVERSAL_AUTH_CLIENT_ID || !parent.INFISICAL_UNIVERSAL_AUTH_CLIENT_SECRET) return parent;
  const login = run('infisical', ['login', '--method=universal-auth', '--plain', ...cloud], {
    encoding: 'utf8', env: parent, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'],
  });
  const token = login.status === 0 && login.stdout.trim();
  if (!token) throw new Error('Infisical machine sign-in failed. Check the CLI installation, client ID and client secret.');
  return { ...parent, INFISICAL_TOKEN: token };
}

function load(app, session) {
  for (const file of ['.env', '.env.local', '.env.development', '.env.development.local']) {
    if (lstatSync(new URL(file, appDir(app)), { throwIfNoEntry: false })) {
      throw new Error(`Move apps/${app}/${file} outside this checkout or use a clean worktree.`);
    }
  }
  const project = session.INFISICAL_PROJECT_ID;
  if (!project) throw new Error('Set INFISICAL_PROJECT_ID to the GymTrack project ID. See README.md.');
  const result = spawnSync('infisical', [
    'export', ...cloud, '--env=dev', `--path=/${app}`, `--projectId=${project}`, '--format=json',
    '--include-imports=false', '--secret-overriding=false', '--expand=false',
  ], { encoding: 'utf8', env: session, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  let rows;
  try {
    if (result.status !== 0) throw new Error();
    rows = JSON.parse(result.stdout);
  } catch {
    throw new Error(`Cannot export DEV /${app}. Check Infisical CLI installation, login and project access.`);
  }
  const env = runtimeEnv(app, rows, session);
  console.log(`Validated DEV /${app} (${rows.length} variables)`);
  return env;
}

function main(app) {
  if (app === 'check') {
    const session = cliEnv(process.env);
    const api = load('api', session);
    const web = load('web', session);
    if (api.SUPABASE_PUBLISHABLE_KEY !== web.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
      throw new Error('DEV publishable keys disagree');
    }
    return;
  }
  if (!['api', 'web'].includes(app)) throw new Error('Expected api, web or check');
  const args = app === 'api' ? ['node_modules/@nestjs/cli/bin/nest.js', 'start', '--watch'] : ['node_modules/next/dist/bin/next', 'dev'];
  const child = spawn(process.execPath, [...args, ...process.argv.slice(3)], {
    cwd: appDir(app), env: load(app, cliEnv(process.env)), stdio: 'inherit',
  });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 143); });
}

if (import.meta.main) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
