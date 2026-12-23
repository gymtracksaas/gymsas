import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import targets from '../../docs/environments.json' with { type: 'json' };

const { dev, prod } = targets;
const cloud = ['--domain=https://app.infisical.com/api', '--silent', '--telemetry=false'];
const system = ['PATH', 'HOME', 'USER', 'LANG', 'TERM', 'TMPDIR', 'TEMP', 'TMP', 'SystemRoot', 'USERPROFILE', 'LOCALAPPDATA'];
const root = new URL('../../', import.meta.url);
const appDir = (app) => new URL(`apps/${app}/`, root);
const localFiles = { api: ['.env'], web: ['.env.development.local', '.env.local', '.env.development', '.env'] };
const readEnv = (url) => parseEnv(readFileSync(url, 'utf8'));
const withoutInfisical = (env) => Object.fromEntries(Object.entries(env).filter(([key]) => !key.startsWith('INFISICAL_')));

function sharedFile(base) {
  const here = new URL('.env.dev', base);
  if (existsSync(here)) return here;
  const { stdout } = spawnSync('git', ['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: fileURLToPath(base), encoding: 'utf8', timeout: 2000 });
  const common = stdout?.trim();
  const primary = common && basename(common) === '.git' && pathToFileURL(join(dirname(common), '.env.dev'));
  return primary && existsSync(primary) ? primary : null;
}

function localObserve(env) {
  if (env.OBSERVE_ENABLED !== 'true' || (env.OBSERVE_LOCAL_APP_KEY?.trim() && env.OBSERVE_LOCAL_APP_SECRET?.trim())) return env;
  console.warn('Observe disabled for local DEV. Local credentials are missing.');
  return { ...env, OBSERVE_ENABLED: 'false' };
}

function allowedNames(app, example = readFileSync(new URL('.env.example', appDir(app)), 'utf8')) {
  return new Set(Object.keys(parseEnv(example)).filter((key) =>
    app === 'web' ? key.startsWith('NEXT_PUBLIC_') || ['DEMO_REQUEST_RELAY_SECRET', 'DEMO_REQUEST_TRUSTED_PROXY_HOPS', 'GYMTRACK_TRACE_SIGNING_KEY'].includes(key) : !key.startsWith('GRAFANA_PROD_')));
}

function validDatabase(value) {
  if (!URL.canParse(value)) return false;
  const db = new URL(value);
  return ['postgres:', 'postgresql:'].includes(db.protocol)
    && db.username === `gymtrack_runtime.${dev.projectRef}` && db.password
    && db.host === `${dev.poolerHost}:6543` && db.pathname === '/postgres'
    && db.search === '?sslmode=require' && !db.hash;
}

export function runtimeEnv(app, rows, parent) {
  const allowed = allowedNames(app);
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
    return localObserve(env);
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

export function connect(parent, run = spawnSync) {
  if (!parent.INFISICAL_PROJECT_ID) return { reason: 'Infisical is not set up on this machine (no INFISICAL_PROJECT_ID).' };
  try {
    return { session: cliEnv(parent, run) };
  } catch (error) {
    return { reason: error.message };
  }
}

function readRows(session, args, label, run = spawnSync) {
  const result = run('infisical', [
    ...args, ...cloud, '--env=dev', `--projectId=${session.INFISICAL_PROJECT_ID}`,
    '--include-imports=false', '--secret-overriding=false', '--expand=false',
  ], { encoding: 'utf8', env: session, timeout: 20000, stdio: ['ignore', 'pipe', 'pipe'] });
  try {
    const rows = result.status === 0 && JSON.parse(result.stdout);
    if (!Array.isArray(rows)) throw new Error();
    return rows;
  } catch {
    throw new Error(`Cannot read ${label}. Check Infisical CLI installation, login and project access.`);
  }
}

const readFolder = (app, session, run) => readRows(session, ['export', `--path=/${app}`, '--format=json'], `DEV /${app}`, run);

export function localEnv(app, parent, base = root) {
  const directory = new URL(`apps/${app}/`, base);
  const files = localFiles[app].filter((name) => existsSync(new URL(name, directory)));
  if (files.length) {
    const values = Object.assign({}, ...files.map((name) => readEnv(new URL(name, directory))).reverse(), withoutInfisical(parent));
    const targets = ['DATABASE_URL', 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'].map((name) => values[name] ?? '');
    if (targets.some((value) => value.includes(prod.projectRef))) throw new Error(`apps/${app}/${files[0]} points to PROD. Local apps never start against PROD.`);
    return { env: app === 'api' ? localObserve(values) : withoutInfisical(parent), source: `apps/${app}/${files[0]}` };
  }
  const shared = sharedFile(base);
  if (!shared) return null;
  const names = allowedNames(app);
  const rows = Object.entries(readEnv(shared)).filter(([key]) => names.has(key)).map(([key, value]) => ({ key, value }));
  try {
    return { env: runtimeEnv(app, rows, parent), source: '.env.dev' };
  } catch (error) {
    throw new Error(`Your local .env.dev cannot run apps/${app}. ${error.message}`, { cause: error });
  }
}

export function load(app, parent, { session, reason } = connect(parent), { base = root, run = spawnSync } = {}) {
  if (session) {
    try {
      const rows = readFolder(app, session, run);
      const env = runtimeEnv(app, rows, session);
      console.log(`Validated DEV /${app} (${rows.length} variables)`);
      const leftover = localFiles[app].find((name) => existsSync(new URL(`apps/${app}/${name}`, base)));
      if (!leftover) return { env, source: 'Infisical' };
      console.warn(`apps/${app}/${leftover} also exists. Infisical values win, but its extra names still load. Move it away when you no longer need it.`);
      return { env: app === 'api' ? { OBSERVE_ENABLED: 'false', ...env } : env, source: 'Infisical' };
    } catch (error) {
      reason = error.message;
    }
  }
  let local;
  try {
    local = localEnv(app, parent, base);
  } catch (error) {
    throw new Error(`${reason} ${error.message}`, { cause: error });
  }
  if (!local) throw new Error(`${reason} No local env file was found for apps/${app} either. See README.md#develop-locally.`);
  console.warn(`${reason} Using your local ${local.source} for apps/${app}.`);
  return local;
}

export function pickKeys(names, parent, { session, reason } = connect(parent), { base = root, run = spawnSync } = {}) {
  const found = Object.fromEntries(names.filter((name) => parent[name]).map((name) => [name, parent[name]]));
  const missing = () => names.filter((name) => !found[name]);
  if (session && missing().length) {
    try {
      const rows = readRows(session, ['secrets', '--path=/', '--recursive', '--output=json'], 'DEV keys', run);
      for (const name of missing()) {
        const values = new Set(rows.filter((row) => row.secretKey === name && row.secretValue && !row.secretValueHidden).map((row) => row.secretValue));
        if (values.size > 1) reason = `${name} has different values in several Infisical folders.`;
        if (values.size === 1) [found[name]] = values;
      }
    } catch (error) {
      reason = error.message;
    }
  }
  const shared = missing().length && sharedFile(base);
  if (shared) {
    const values = readEnv(shared);
    for (const name of missing()) if (values[name]) found[name] = values[name];
  }
  if (missing().length) {
    throw new Error(`Not available on this machine: ${missing().join(', ')}. ${reason ?? 'Not in Infisical DEV or .env.dev.'} Skip only the step that needs it and continue.`);
  }
  return found;
}

export function describeMachine(parent, base = root) {
  const cli = (parent.PATH ?? '').split(delimiter).some((directory) => directory
    && ['infisical', 'infisical.exe'].some((name) => existsSync(join(directory, name))));
  if (parent.INFISICAL_PROJECT_ID && cli) return 'using Infisical. The apps read the latest DEV values each time they start.';
  const local = sharedFile(base)
    || Object.entries(localFiles).some(([app, names]) => names.some((name) => existsSync(new URL(`apps/${app}/${name}`, base))));
  return local
    ? 'using your local env files. Infisical is not set up here.'
    : 'not set up on this machine yet. See README.md#develop-locally.';
}

function addedNames(app, before) {
  const file = `apps/${app}/.env.example`;
  const old = spawnSync('git', ['show', `${before}:${file}`], { cwd: root, encoding: 'utf8', timeout: 2000 });
  if (old.status !== 0) return [];
  const known = allowedNames(app, old.stdout);
  return [...allowedNames(app)].filter((name) => !known.has(name));
}

function sync(event) {
  console.log(`Env: ${describeMachine(process.env)}`);
  const before = event === 'pull' ? 'ORIG_HEAD'
    : spawnSync('git', ['merge-base', 'HEAD', 'origin/develop'], { cwd: root, encoding: 'utf8', timeout: 2000 }).stdout?.trim();
  if (!before) return;
  for (const app of ['api', 'web']) {
    const names = addedNames(app, before);
    if (names.length) console.log(`Env: new for apps/${app}: ${names.join(', ')}. The values belong in Infisical DEV /${app}, or in your local env.`);
  }
}

function start(command, args, options) {
  const child = spawn(command, args, { ...options, stdio: 'inherit' });
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => child.kill(signal));
  child.on('error', () => {
    console.error(`Cannot start ${command}`);
    process.exitCode = 127;
  });
  child.on('exit', (code, signal) => { process.exitCode = code ?? (signal === 'SIGINT' ? 130 : 143); });
}

function main(app) {
  if (app === 'sync') {
    try {
      sync(process.argv[3]);
    } catch {
      console.log('Env: check skipped.');
    }
    return;
  }
  if (app === 'run') {
    const [names = '', ...rest] = process.argv.slice(3);
    const [command, ...args] = rest[0] === '--' ? rest.slice(1) : rest;
    if (!/^[A-Z][A-Z0-9_]*(,[A-Z][A-Z0-9_]*)*$/.test(names) || !command) throw new Error('Usage: pnpm env:run NAME[,NAME] <command>');
    start(command, args, { env: { ...withoutInfisical(process.env), ...pickKeys(names.split(','), process.env) } });
    return;
  }
  if (app === 'check') {
    const access = connect(process.env);
    const api = load('api', process.env, access);
    const web = load('web', process.env, access);
    if (api.source === 'Infisical' && web.source === 'Infisical' && api.env.SUPABASE_PUBLISHABLE_KEY !== web.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
      throw new Error('DEV publishable keys disagree');
    }
    return;
  }
  if (!['api', 'web'].includes(app)) throw new Error('Expected api, web, check, sync or run');
  const args = app === 'api' ? ['node_modules/@nestjs/cli/bin/nest.js', 'start', '--watch'] : ['node_modules/next/dist/bin/next', 'dev'];
  start(process.execPath, [...args, ...process.argv.slice(3)], { cwd: fileURLToPath(appDir(app)), env: load(app, process.env).env });
}

if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main(process.argv[2]);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
