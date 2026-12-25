import { spawnSync, spawn } from 'node:child_process';
import { existsSync, readFileSync, realpathSync } from 'node:fs';
import { basename, delimiter, dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';
import targets from '../../docs/environments.json' with { type: 'json' };
import { runLocalGit } from './local-git.mjs';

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
  const result = runLocalGit(['rev-parse', '--path-format=absolute', '--git-common-dir'], { cwd: fileURLToPath(base), encoding: 'utf8', timeout: 2000 });
  const common = result.status === 0 && result.stdout?.trim();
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

function loopback(value, protocols) {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  return protocols.includes(url.protocol) && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
}

export function runtimeEnv(app, rows, parent, local = false) {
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
  const localHttp = (url) => local && loopback(url, ['http:', 'https:']);
  const auth = app === 'api' ? env.SUPABASE_URL : env.NEXT_PUBLIC_SUPABASE_URL;
  const valid = (auth === dev.apiUrl || localHttp(auth)) && (app === 'api'
    ? (validDatabase(env.DATABASE_URL) || (local && loopback(env.DATABASE_URL, ['postgres:', 'postgresql:'])))
      && env.SUPABASE_PUBLISHABLE_KEY?.trim()
      && (local || (env.PORT === '3001' && env.CORS_ALLOWED_ORIGINS?.split(',').some((origin) => origin.trim() === 'http://localhost:3000')))
    : env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY?.trim()
      && (env.NEXT_PUBLIC_API_URL === 'http://localhost:3001' || localHttp(env.NEXT_PUBLIC_API_URL)));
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

function appFiles(app, base) {
  const directory = new URL(`apps/${app}/`, base);
  const files = localFiles[app].filter((name) => existsSync(new URL(name, directory)));
  const values = Object.assign({}, ...files.map((name) => readEnv(new URL(name, directory))).reverse());
  return { files, values };
}

function maskFrameworkEnvOverrides(env, values) {
  for (const key of Object.keys(values)) if (!Object.hasOwn(env, key)) env[key] = '';
  return env;
}

export function localEnv(app, parent, base = root) {
  const { files, values } = appFiles(app, base);
  if (files.length) {
    const merged = { ...values, ...parent };
    const source = `apps/${app}/${files[0]}`;
    const targets = ['DATABASE_URL', 'SUPABASE_URL', 'NEXT_PUBLIC_SUPABASE_URL'].map((name) => merged[name] ?? '');
    if (targets.some((value) => value.includes(prod.projectRef))) throw new Error(`${source} points to PROD. Local apps never start against PROD.`);
    if (app === 'web' && merged.GYMTRACK_API_URL) {
      if (!loopback(merged.GYMTRACK_API_URL, ['http:', 'https:'])) throw new Error(`Missing or unsafe GYMTRACK_API_URL in ${source} or the shell.`);
      merged.NEXT_PUBLIC_API_URL ??= merged.GYMTRACK_API_URL;
    }
    const names = allowedNames(app);
    const rows = Object.entries(merged).filter(([key]) => names.has(key)).map(([key, value]) => ({ key, value }));
    const env = runtimeEnv(app, rows, parent, true);
    if (app === 'web' && merged.GYMTRACK_API_URL) env.GYMTRACK_API_URL = merged.GYMTRACK_API_URL;
    return { env: maskFrameworkEnvOverrides(env, values), source };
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
      const { files, values } = appFiles(app, base);
      if (files.length) console.warn(`apps/${app}/${files[0]} also exists. Infisical values win.`);
      if (app === 'api' && files.length) env.OBSERVE_ENABLED ??= 'false';
      return { env: maskFrameworkEnvOverrides(env, values), source: 'Infisical' };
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
  if (parent.INFISICAL_PROJECT_ID && cli) return 'Infisical CLI and project ID found. Run pnpm env:check to verify access.';
  const local = sharedFile(base)
    || Object.entries(localFiles).some(([app, names]) => names.some((name) => existsSync(new URL(`apps/${app}/${name}`, base))));
  return local
    ? 'using your local env files. Infisical is not set up here.'
    : 'not set up on this machine yet. See README.md#develop-locally.';
}

function sync(event, remote) {
  if (process.env.CI || process.env.VERCEL) return;
  console.log(`Env: ${describeMachine(process.env)}`);
  const deadline = Date.now() + 750;
  const git = (...args) => {
    const timeout = deadline - Date.now();
    if (timeout <= 0) return null;
    const result = runLocalGit(args, {
      cwd: root, encoding: 'utf8', timeout, env: { ...process.env, GIT_NO_LAZY_FETCH: '1', GIT_TERMINAL_PROMPT: '0' },
    });
    return result.status === 0 ? result.stdout : null;
  };
  const compare = (before, after) => {
    if (!before || before === after) return;
    for (const app of ['api', 'web']) {
      const file = `apps/${app}/.env.example`;
      const old = git('show', `${before}:${file}`);
      const current = git('show', `${after}:${file}`);
      if (old === null || current === null) continue;
      const known = allowedNames(app, old);
      const names = [...allowedNames(app, current)].filter((name) => !known.has(name));
      if (names.length) console.log(`Env: new for apps/${app}: ${names.join(', ')}. The values belong in Infisical DEV /${app}, or in your local env.`);
    }
  };
  if (event === 'pull') return compare('ORIG_HEAD', 'HEAD');
  if (event !== 'push' || process.stdin.isTTY) return;
  for (const line of readFileSync(0, 'utf8').split('\n')) {
    const [, after, ref, old] = line.split(' ');
    if (!ref?.startsWith('refs/heads/') || /^0+$/.test(after)) continue;
    const before = /^0+$/.test(old) ? git('merge-base', after, `refs/remotes/${remote}/develop`)?.trim() : old;
    compare(before, after);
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
      sync(process.argv[3], process.argv[4]);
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
    if (api.env.SUPABASE_URL !== web.env.NEXT_PUBLIC_SUPABASE_URL || api.env.SUPABASE_PUBLISHABLE_KEY !== web.env.NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY) {
      throw new Error('DEV Auth URLs or publishable keys disagree');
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
