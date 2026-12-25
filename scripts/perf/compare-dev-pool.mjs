import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { cpSync, lstatSync, mkdtempDisposableSync, readdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { dirname, join, resolve, sep } from 'node:path';
import { createInterface } from 'node:readline';
import { setTimeout as delay } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';

const root = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const DEV_PROJECT_REF = 'hlycqcypnlycidpgkkyb';
const GRAFANA_QUERY = 'https://mintkitchen2093.grafana.net/api/datasources/proxy/uid/grafanacloud-prom/api/v1/query_range';
const INSTANCES = 3;
const METRICS_DELAY_MS = 90_000;
const QUIET_SWAP_IN_PAGES = 20;
const QUIET_CONNECTION_MARGIN = 2;
const RECOVERY_LIMIT_MS = 15 * 60_000;
const RECOVERY_POLL_MS = 30_000;

const { values } = parseArgs({
  options: {
    setups: { type: 'string', default: '4:2' },
    runs: { type: 'string', default: '1' },
    minutes: { type: 'string', default: '5' },
    'round-seconds': { type: 'string', default: '15' },
    dist: { type: 'string', default: 'apps/api/dist' },
    'password-file': { type: 'string' },
    output: { type: 'string' },
  },
});

function positiveInteger(name, value, maximum) {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed < 1 || parsed > maximum) throw new Error(`--${name} must be between 1 and ${maximum}`);
  return parsed;
}

function required(name) {
  const value = process.env[name]?.trim();
  if (!value) throw new Error(`${name} is required`);
  return value;
}

const setups = values.setups.split(',').map((entry) => {
  const pair = /^([2-4]):([1-3])$/u.exec(entry);
  if (!pair || pair[0] !== entry || Number(pair[2]) >= Number(pair[1])) {
    throw new Error('--setups takes max:heavy pairs such as 4:2,2:1');
  }
  return { name: entry, max: Number(pair[1]), heavy: Number(pair[2]) };
});
const runs = positiveInteger('runs', values.runs, 10);
const minutes = positiveInteger('minutes', values.minutes, 15);
const roundMs = positiveInteger('round-seconds', values['round-seconds'], 120) * 1_000;
const instanceOffsetMs = roundMs / 12;
if (!values['password-file']) throw new Error('--password-file is required');
const supabaseUrl = required('SUPABASE_URL');
if (new URL(supabaseUrl).origin !== `https://${DEV_PROJECT_REF}.supabase.co` || !required('DATABASE_URL').includes(DEV_PROJECT_REF)) {
  throw new Error('This script only runs against the DEV project');
}
const publishableKey = required('SUPABASE_PUBLISHABLE_KEY');
const grafanaToken = required('GRAFANA_TOKEN');

async function signIn(email) {
  const response = await fetch(`${supabaseUrl}/auth/v1/token?grant_type=password`, {
    method: 'POST',
    headers: { apikey: publishableKey, 'content-type': 'application/json' },
    body: JSON.stringify({ email, password: readFileSync(values['password-file'], 'utf8').trim() }),
  });
  if (!response.ok) throw new Error(`A DEV test account could not sign in (${response.status})`);
  return (await response.json()).access_token;
}

function replaceOnce(file, pairs) {
  let source = readFileSync(file, 'utf8');
  for (const [before, after] of pairs) {
    if (source.split(before).length !== 2) throw new Error(`Expected one "${before}" in ${file}`);
    source = source.replace(before, after);
  }
  writeFileSync(file, source);
}

function resolveDist(apiRoot, value) {
  const requested = resolve(root, value);
  if (!requested.startsWith(apiRoot + sep) || realpathSync(apiRoot) !== apiRoot) {
    throw new Error('--dist must be a directory inside apps/api with no symlinks');
  }
  let dist = apiRoot;
  for (const segment of requested.slice(apiRoot.length + 1).split(sep)) {
    const entry = readdirSync(dist, { withFileTypes: true }).find(item => item.name === segment);
    if (!entry?.isDirectory()) throw new Error('Build the API first with pnpm build:api and select a directory without symlinks');
    dist = join(dist, entry.name);
  }
  if (!lstatSync(join(dist, 'main.js'), { throwIfNoEntry: false })?.isFile()) {
    throw new Error('Build the API first with pnpm build:api (main.js must be a regular file)');
  }
  return dist;
}

function prepareBuild(dist, workspace, { max, heavy }) {
  const target = join(workspace, `${max}-${heavy}`);
  cpSync(dist, target, {
    recursive: true,
    filter(source) {
      const entry = lstatSync(source);
      if (!entry.isDirectory() && !entry.isFile()) {
        throw new Error(`--dist must contain only regular files and directories: ${source}`);
      }
      return true;
    },
  });
  writeFileSync(join(target, 'package.json'), '{"type":"module"}\n');
  replaceOnce(join(target, 'database/database.service.js'), [
    ['max: 4,', `max: ${max},`],
    ['const MAX_HEAVY_READS = 2;', `const MAX_HEAVY_READS = ${heavy};`],
  ]);
  replaceOnce(join(target, 'telemetry/telemetry.bootstrap.js'), [
    ["env.DATABASE_URL?.startsWith('postgresql://gymtrack_runtime@127.0.0.1:')", 'true'],
  ]);
  return target;
}

function unusedPort() {
  return new Promise((done, fail) => {
    const server = createServer().once('error', fail).listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      server.close(() => done(port));
    });
  });
}

async function startInstance(build, completions) {
  const port = await unusedPort();
  const child = spawn(process.execPath, [join(build, 'main.js')], {
    env: {
      PATH: process.env.PATH,
      PORT: String(port),
      DATABASE_URL: process.env.DATABASE_URL,
      SUPABASE_URL: supabaseUrl,
      SUPABASE_PUBLISHABLE_KEY: publishableKey,
      RBAC_CUSTOM_ROLE_ACTIONS: '*',
      E2E_ENVIRONMENT: 'isolated',
      GYMTRACK_PERF_JOURNEY: '1',
      GYMTRACK_TRACE_SIGNING_KEY: randomBytes(32).toString('hex'),
    },
    stdio: ['ignore', 'pipe', 'ignore'],
  });
  createInterface({ input: child.stdout }).on('line', (line) => {
    if (!line.includes('"http.server.request.completed"')) return;
    try {
      completions.push(JSON.parse(line));
    } catch {}
  });
  const url = `http://127.0.0.1:${port}`;
  for (let attempt = 0; attempt < 300; attempt += 1) {
    if (child.exitCode !== null) throw new Error(`An API process exited with ${child.exitCode}`);
    const response = await fetch(`${url}/health`).catch(() => null);
    if (response?.ok) return { child, url };
    await delay(100);
  }
  child.kill('SIGKILL');
  throw new Error('An API process did not become healthy');
}

async function stopInstance({ child }) {
  if (child.exitCode !== null) return;
  const exited = new Promise((done) => child.once('exit', done));
  child.kill('SIGTERM');
  const timer = setTimeout(() => child.kill('SIGKILL'), 10_000);
  await exited;
  clearTimeout(timer);
}

async function send(url, { name, path, token, organization, body }) {
  const startedAt = performance.now();
  try {
    const response = await fetch(url + path, {
      method: body ? 'POST' : 'GET',
      headers: {
        ...(token ? { authorization: `Bearer ${token}` } : {}),
        ...(organization ? { 'x-organization-id': organization, 'x-gymtrack-workspace': 'selected' } : {}),
        ...(body ? { 'content-type': 'application/json' } : {}),
      },
      ...(body ? { body: JSON.stringify(body) } : {}),
      signal: AbortSignal.timeout(30_000),
    });
    const text = await response.text();
    const failedSections = path === '/dashboard-overview' && response.ok
      ? text.trim().split('\n').filter((line) => Object.values(JSON.parse(line)).includes(null)).length
      : 0;
    return { name, status: response.status, ms: performance.now() - startedAt, failedSections, text };
  } catch (error) {
    return { name, status: 0, ms: performance.now() - startedAt, failedSections: 0, error: error?.name ?? 'Error' };
  }
}

function requestsFor(accounts) {
  const { owner, staff } = accounts;
  const forOwner = { token: owner.token, organization: owner.organization };
  return [
    [{ name: 'dashboard', path: '/dashboard-overview', ...forOwner }, { name: 'context', path: '/v1/me/context', token: staff.token }],
    [{ name: 'members', path: '/members?limit=25&offset=0', ...forOwner }, {
      name: 'anonymous',
      path: '/staff-invitations/account-eligibility',
      body: { token: randomBytes(32).toString('base64url'), email: 'pool-comparison@example.invalid' },
    }],
    [
      { name: 'dashboard', path: '/dashboard-overview', token: staff.token, organization: staff.organization },
      { name: 'plans', path: '/membership-plans?limit=25&offset=0', ...forOwner },
    ],
    [{ name: 'memberships', path: '/memberships?limit=25&offset=0', ...forOwner }],
  ];
}

const quantile = (samples, at) => {
  const sorted = [...samples].sort((left, right) => left - right);
  return sorted.length ? Math.round(sorted[Math.max(0, Math.ceil(at * sorted.length) - 1)] * 10) / 10 : null;
};

async function hostMetrics(from, to) {
  const selector = `supabase_project_ref="${DEV_PROJECT_REF}"`;
  const queries = {
    memory_available_min_mb: [`node_memory_MemAvailable_bytes{${selector}} / 1048576`, Math.min],
    swap_used_max_mb: [`(node_memory_SwapTotal_bytes{${selector}} - node_memory_SwapFree_bytes{${selector}}) / 1048576`, Math.max],
    swap_in_pages_per_s_max: [`rate(node_vmstat_pswpin{${selector}}[5m])`, Math.max],
    major_faults_per_s_max: [`rate(node_vmstat_pgmajfault{${selector}}[5m])`, Math.max],
    connections_max: [`sum by (supabase_project_ref) (pg_stat_database_num_backends{${selector}})`, Math.max],
  };
  const result = {};
  for (const [name, [query, pick]] of Object.entries(queries)) {
    const parameters = new URLSearchParams({ query, start: String(from / 1000), end: String(to / 1000), step: '30' });
    const response = await fetch(`${GRAFANA_QUERY}?${parameters}`, { headers: { authorization: `Bearer ${grafanaToken}` } });
    if (!response.ok) throw new Error(`Grafana answered ${response.status} for ${name}`);
    const samples = (await response.json()).data.result.flatMap((series) => series.values.map(([, value]) => Number(value)));
    result[name] = samples.length ? Math.round(pick(...samples) * 10) / 10 : null;
  }
  return result;
}

const quietSignals = async () => {
  const selector = `supabase_project_ref="${DEV_PROJECT_REF}"`;
  const read = async (query) => {
    const parameters = new URLSearchParams({ query, start: String(Date.now() / 1000 - 30), end: String(Date.now() / 1000), step: '30' });
    const response = await fetch(`${GRAFANA_QUERY}?${parameters}`, { headers: { authorization: `Bearer ${grafanaToken}` } });
    const value = response.ok ? (await response.json()).data.result[0]?.values.at(-1)?.[1] : undefined;
    return value === undefined ? Number.POSITIVE_INFINITY : Number(value);
  };
  return {
    swapIn: await read(`max(rate(node_vmstat_pswpin{${selector}}[3m]))`),
    connections: await read(`sum(pg_stat_database_num_backends{${selector}})`),
  };
};

async function waitUntilQuiet(connectionLimit) {
  const startedAt = Date.now();
  for (;;) {
    const { swapIn, connections } = await quietSignals();
    if (swapIn < QUIET_SWAP_IN_PAGES && connections <= connectionLimit) return { connections, waitedMs: Date.now() - startedAt };
    if (Date.now() - startedAt > RECOVERY_LIMIT_MS) {
      throw new Error(`DEV did not recover in 15 minutes: swap-in ${Math.round(swapIn)} pages/s, ${connections} connections`);
    }
    await delay(RECOVERY_POLL_MS);
  }
}

async function measure(setup, build, run) {
  const accounts = {};
  for (const [name, variable] of [['owner', 'GYMTRACK_DEV_OWNER_EMAIL'], ['staff', 'GYMTRACK_DEV_STAFF_EMAIL']]) {
    accounts[name] = { token: await signIn(required(variable)) };
  }
  const completions = [];
  const instances = await Promise.allSettled(Array.from({ length: INSTANCES }, () => startInstance(build, completions)));
  const started = instances.flatMap((result) => result.status === 'fulfilled' ? [result.value] : []);
  try {
    const failed = instances.find(({ status }) => status === 'rejected');
    if (failed) throw failed.reason;
    for (const account of Object.values(accounts)) {
      const context = await send(started[0].url, { name: 'context', path: '/v1/me/context', token: account.token });
      account.organization = JSON.parse(context.text ?? '{}').organizations?.[0]?.id;
      if (!account.organization) throw new Error(`A DEV test account has no gym (${context.status})`);
    }
    const before = await hostMetrics(Date.now() - 300_000, Date.now());
    completions.length = 0;
    const samples = [];
    const pending = new Set();
    const startedAt = Date.now();
    const rounds = Math.floor((minutes * 60_000) / roundMs);
    for (let round = 0; round < rounds; round += 1) {
      for (const [position, { url }] of started.entries()) {
        for (const [slot, requests] of requestsFor(accounts).entries()) {
          const wait = position * instanceOffsetMs + slot * (roundMs / 4);
          for (const request of requests) {
            const work = delay(wait).then(() => send(url, request)).then((sample) => {
              delete sample.text;
              samples.push(sample);
              pending.delete(work);
            });
            pending.add(work);
          }
        }
      }
      await delay(Math.max(0, startedAt + (round + 1) * roundMs - Date.now()));
    }
    await Promise.all(pending);
    const finishedAt = Date.now();
    await delay(METRICS_DELAY_MS);
    const routes = Object.fromEntries([...new Set(samples.map(({ name }) => name))].map((name) => {
      const matching = samples.filter((sample) => sample.name === name);
      return [name, {
        requests: matching.length,
        p50_ms: quantile(matching.map(({ ms }) => ms), 0.5),
        p95_ms: quantile(matching.map(({ ms }) => ms), 0.95),
        statuses: Object.fromEntries(Object.entries(Object.groupBy(matching, ({ status }) => status)).map(([status, all]) => [status, all.length])),
        failed_sections: matching.reduce((total, sample) => total + sample.failedSections, 0),
      }];
    }));
    const database = Object.fromEntries(Object.entries(Object.groupBy(completions, ({ route }) => route ?? 'unknown')).map(([route, events]) => [route, {
      events: events.length,
      statements: quantile(events.map((event) => event.db_statements ?? 0), 0.5),
      transactions: quantile(events.map((event) => event.db_transactions ?? 0), 0.5),
      acquire_p95_ms: quantile(events.map((event) => event.db_acquire_ms ?? 0), 0.95),
      admission_p95_ms: quantile(events.map((event) => event.db_admission_ms ?? 0), 0.95),
      admission_rejections: events.reduce((total, event) => total + (event.db_admission_rejections ?? 0), 0),
      connections_opened: events.reduce((total, event) => total + (event.db_connections_opened ?? 0), 0),
    }]));
    return {
      setup: setup.name,
      run,
      round_seconds: roundMs / 1_000,
      window: { from: new Date(startedAt).toISOString(), to: new Date(finishedAt).toISOString() },
      host_before: before,
      host: await hostMetrics(startedAt, finishedAt + 30_000),
      unavailable: samples.filter(({ status }) => status === 503).length,
      failed: samples.filter(({ status }) => status === 0 || status >= 400).length,
      routes,
      database,
    };
  } finally {
    await Promise.all(started.map(stopInstance));
  }
}

const results = [];
{
  const apiRoot = join(root, 'apps/api');
  const dist = resolveDist(apiRoot, values.dist);
  using workspace = mkdtempDisposableSync(join(dirname(dist), '.pool-comparison-'));
  const builds = new Map();
  for (const setup of setups) {
    if (!builds.has(setup.name)) builds.set(setup.name, prepareBuild(dist, workspace.path, setup));
  }
  const { connections: quietConnections } = await waitUntilQuiet(Number.MAX_SAFE_INTEGER);
  for (let run = 1; run <= runs; run += 1) {
    for (const setup of run % 2 ? setups : [...setups].reverse()) {
      const { waitedMs } = await waitUntilQuiet(quietConnections + QUIET_CONNECTION_MARGIN);
      const result = { ...await measure(setup, builds.get(setup.name), run), recovery_wait_s: Math.round(waitedMs / 1_000) };
      results.push(result);
      console.log(JSON.stringify(result));
      if (values.output) writeFileSync(values.output, `${JSON.stringify(results, null, 2)}\n`);
    }
  }
}
