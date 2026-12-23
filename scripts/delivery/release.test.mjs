import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { PRODUCTION_SECRET_NAMES } from './release-guards.mjs';
import { runPhase } from './release.mjs';

const registry = JSON.parse(readFileSync(new URL('../../docs/environments.json', import.meta.url), 'utf8'));
const sha = 'a'.repeat(40);
const oldSha = 'b'.repeat(40);
const releaseSteps = ['check', 'stage', 'backup', 'migrate', 'test-staged', 'promote', 'test-live', 'publish'];
const onlyForNewCode = new Set(['stage', 'backup', 'migrate', 'test-staged', 'promote']);
const domains = { api: 'api.gymtrack.space', web: 'www.gymtrack.space' };
const throughVersion = '20261223014539';

function startProduction(t, overrides = {}) {
  const directory = mkdtempSync(join(tmpdir(), 'release-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const world = {
    main: sha,
    live: { api: 'dpl_Api0', web: 'dpl_Web0' },
    autoAssign: { api: false, web: false },
    deployments: {
      dpl_Api0: { app: 'api', revision: oldSha }, dpl_Web0: { app: 'web', revision: oldSha },
    },
    pending: [{ name: `${throughVersion}_repair.sql`, checksum: 'c'.repeat(64) }],
    tags: [{ name: 'prod-v1.7.0', sha: oldSha }],
    releases: [], issues: [], commands: [], browsed: [], down: new Set(), opsPrivate: true, fail: {},
    ...overrides,
  };
  const env = {
    ...Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, `${name}-value`])),
    VERCEL_API_PROJECT_ID: 'prj_api', VERCEL_WEB_PROJECT_ID: 'prj_web', VERCEL_ORG_ID: 'team_1',
    PROD_MIGRATION_DATABASE_URL: `postgresql://postgres.jxjdgoleefgdqlfpjsji:migration-password@${registry.prod.poolerHost}:5432/postgres`,
    OPS_REPOSITORY: 'gymtracksaas/ops', GH_TOKEN: 'gh', GITHUB_SHA: sha, PIPELINE_URL: 'https://example.test/run',
  };
  const revisionOf = (app) => world.deployments[world.live[app]].revision;
  const appOf = (host) => (host === domains.api || host.startsWith('api-') ? 'api' : 'web');

  const run = async (command, args, { env: extra = {} } = {}) => {
    const name = command === 'vercel' ? `vercel ${args[0]} ${extra.VERCEL_PROJECT_ID}` : [command === 'git' ? 'git' : 'node', args[0]].join(' ');
    world.commands.push(name);
    const failure = world.fail[name];
    if (failure) {
      if (failure.moves) world.live[appOf(`${extra.VERCEL_PROJECT_ID.slice(4)}-`)] = args[1];
      return { code: 1, stdout: '', stderr: failure.stderr ?? 'failed' };
    }
    if (command === 'git') return { code: 0, stdout: `${sha}\n`, stderr: '' };
    if (command === 'vercel') {
      const app = extra.VERCEL_PROJECT_ID.slice(4);
      if (args[0] === 'deploy') {
        const api = args.includes('--env') && args[args.indexOf('--env') + 1];
        const label = api ? 'pair' : app;
        if (api) assert.equal(api, 'GYMTRACK_API_URL=https://api-staged.vercel.app');
        world.deployments[`dpl_${label}_New`] = { app, revision: args[args.indexOf('--meta') + 1].split('=')[1] };
        return { code: 0, stdout: `building\nhttps://${label}-staged.vercel.app\n`, stderr: '' };
      }
      world.live[app] = args[1];
      if (args[0] === 'promote') world.autoAssign[app] = true;
      return { code: 0, stdout: '', stderr: '' };
    }
    if (args[0].endsWith('playwright/test/cli.js')) {
      const { host } = new URL(extra.RELEASE_WEB_URL);
      world.browsed.push([host, extra.RELEASE_WEB_BYPASS]);
      const broken = world.fail[`browser ${host}`];
      const steps = [{ title: 'staff signs in' }, { title: 'staff cannot collect cash', error: { message: `fill("${env.PROD_SMOKE_STAFF_PASSWORD}")` } }];
      const specs = [
        { title: 'owner', tests: [{ results: [{ status: 'passed', steps: [] }] }] },
        { title: 'staff', tests: [{ results: [{ status: broken ? 'failed' : 'passed', steps: broken ? steps : [] }] }] },
      ];
      return { code: broken ? 1 : 0, stdout: broken === 'crash' ? '' : JSON.stringify({ suites: [{ specs }] }), stderr: '' };
    }
    if (args[0].endsWith('manual-prod.mjs')) {
      const { pending } = world;
      world.pending = [];
      return { code: 0, stdout: JSON.stringify({ from: '20261219115146', throughVersion, pending }), stderr: '' };
    }
    return { code: 0, stdout: '', stderr: '' };
  };

  const github = (path, init) => {
    const body = init.body && JSON.parse(init.body);
    if (path.endsWith('/commits/main')) return Response.json({ sha: world.main });
    if (path.includes('/tags?')) return Response.json(world.tags.map((tag) => ({ name: tag.name, commit: { sha: tag.sha } })));
    if (path.includes('/git/ref/tags/')) {
      const tag = world.tags.find(({ name }) => path.endsWith(`/${name}`));
      return tag ? Response.json({ object: { sha: tag.sha } }) : new Response('', { status: 404 });
    }
    if (path.endsWith('/git/refs')) {
      world.tags.push({ name: body.ref.replace('refs/tags/', ''), sha: body.sha });
      return Response.json({});
    }
    if (path.includes('/releases/tags/')) {
      const release = world.releases.find(({ tag_name: name }) => path.endsWith(`/${name}`));
      return release ? Response.json(release) : new Response('', { status: 404 });
    }
    if (path.endsWith('/releases')) {
      if (world.fail.release) return new Response('', { status: 500 });
      world.releases.push(body);
      return Response.json(body);
    }
    if (path === '/repos/gymtracksaas/ops') return Response.json({ private: world.opsPrivate });
    if (path === '/repos/gymtracksaas/ops/issues') {
      world.issues.push(body);
      return Response.json(body);
    }
    throw new Error(`Unexpected GitHub request ${path}`);
  };

  const vercelApi = (path, init) => {
    const project = /^\/v9\/projects\/prj_(\w+)/.exec(path)?.[1];
    if (project) {
      if (init.method === 'PATCH') world.autoAssign[project] = JSON.parse(init.body).autoAssignCustomDomains;
      return Response.json({ autoAssignCustomDomains: world.autoAssign[project], link: { deployHooks: [] } });
    }
    const domain = /^\/v4\/aliases\/([^?]+)/.exec(path)?.[1];
    if (domain) return Response.json({ deploymentId: world.live[appOf(domain)] });
    const key = decodeURIComponent(/^\/v13\/deployments\/([^?]+)/.exec(path)[1]);
    const id = key.startsWith('dpl_') ? key : `dpl_${key.split('-')[0]}_New`;
    const { app, revision } = world.deployments[id];
    return Response.json({
      id, url: `${id.split('_')[1].toLowerCase()}-staged.vercel.app`, readyState: world.fail[`build ${app}`] ? 'ERROR' : 'READY', target: 'production',
      meta: { releaseSha: revision },
    });
  };

  const application = (url, init) => {
    const app = appOf(url.hostname);
    const staged = url.hostname.endsWith('.vercel.app');
    if (staged && !init.headers?.['x-vercel-protection-bypass']) return new Response('', { status: 401 });
    const revision = staged ? sha : revisionOf(app);
    if (world.down.has(`${app} ${revision}`)) return new Response('', { status: 500 });
    if (url.pathname === '/dashboard/members') return new Response('', { status: 307, headers: { location: '/login' } });
    if (url.pathname === '/v1/me/context') {
      if (!init.headers?.Authorization) return new Response('', { status: 401 });
      return Response.json({ platformAdmin: false, organizations: [{ id: 'org', status: 'active', sites: [{ id: 'site' }] }] });
    }
    if (url.pathname === '/members' && init.method === 'POST') return Response.json({ id: 'member' }, { status: 201 });
    if (url.pathname === '/members') return Response.json({ items: [{ id: 'member' }] });
    return Response.json({ id: 'member' });
  };

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === 'api.github.com') return github(url.pathname + url.search, init);
    if (url.hostname === 'api.vercel.com') return vercelApi(url.pathname + url.search, init);
    if (url.hostname.endsWith('.supabase.co')) return Response.json({ access_token: 'jwt' });
    world.onRequest?.(url, world);
    return application(url, init);
  };

  const backUp = async ({ release, recipient }) => {
    world.commands.push('backup');
    assert.deepEqual(release, { tag: 'prod-v1.8.0', sha });
    assert.equal(recipient, env.BACKUP_PUBLIC_KEY);
    if (world.fail.backup) throw new Error('The restored copy differs from production in: app.payments.');
    return { verified: true, name: 'backup-1', tables: 3, restoreSeconds: 4, rehearsed: world.pending.length, sha256: 'd'.repeat(64) };
  };

  const checkReadiness = async () => {
    const passed = !world.fail.readiness;
    return { ready: passed, rows: [{ name: 'Test gym', passed, detail: passed ? 'fine' : 'The test gym must not require a cash code.' }] };
  };

  let runs = 0;
  const release = async () => {
    runs += 1;
    const runnerTemp = join(directory, String(runs));
    const lines = [];
    const options = { env: { ...env, RUNNER_TEMP: runnerTemp }, run, fetchImpl, sleep: async () => {}, log: (line) => lines.push(line), backUp, checkReadiness };
    const statePath = join(runnerTemp, 'release-state/release.json');
    let error;
    for (const step of releaseSteps) {
      if (onlyForNewCode.has(step) && JSON.parse(readFileSync(statePath, 'utf8')).alreadyLive) continue;
      try {
        await runPhase(step, options);
      } catch (caught) {
        error = caught;
        break;
      }
    }
    if (error) await runPhase('restore', options).catch((caught) => { error = caught; });
    await runPhase('report', options);
    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    return { error, state, output: lines.join('\n'), caFileLeft: existsSync(join(runnerTemp, 'release-state/prod-ca.pem')) };
  };
  return { world, env, release };
}

const previousPair = { api: 'dpl_Api0', web: 'dpl_Web0' };
const browserCommand = 'node node_modules/@playwright/test/cli.js';
const newPair = { api: 'dpl_api_New', web: 'dpl_web_New' };

test('a release builds first, backs up, migrates, moves the API then the web, and tags last', async (t) => {
  const { world, env, release } = startProduction(t);
  const { error, state, caFileLeft } = await release();
  assert.equal(error, undefined);
  assert.deepEqual(world.commands, [
    'git rev-parse',
    'vercel deploy prj_api', 'vercel deploy prj_web', 'vercel deploy prj_web', 'backup',
    'node scripts/db/manual-prod.mjs', 'node scripts/db/verify-api-runtime.mjs', browserCommand,
    'vercel promote prj_api', 'vercel promote prj_web', browserCommand,
  ]);
  assert.deepEqual(world.browsed, [['pair-staged.vercel.app', env.VERCEL_WEB_PROTECTION_BYPASS_SECRET], [domains.web, '']]);
  assert.deepEqual(world.live, newPair);
  assert.deepEqual(world.autoAssign, { api: false, web: false });
  assert.deepEqual(world.tags.at(-1), { name: 'prod-v1.8.0', sha });
  assert.match(world.releases[0].body, /dpl_api_New[\s\S]*PASSED/);
  assert.deepEqual(world.issues, []);
  assert.equal(caFileLeft, false);
  assert.ok(state.steps.every(({ status }) => status === 'passed'));
});

for (const [title, overrides, expected] of [
  ['the API build fails', { fail: { 'build api': true } }, /staged api build is not a ready/],
  ['the web build fails', { fail: { 'vercel deploy prj_web': {} } }, /vercel deploy failed for the web/],
  ['the backup cannot be verified', { fail: { backup: true } }, /restored copy differs from production/],
  ['production is not ready', { fail: { readiness: true } }, /Not ready: Test gym: The test gym must not require a cash code/],
  ['main moved', { main: oldSha }, /main moved/],
  ['the live pair is mixed', { deployments: { dpl_Api0: { app: 'api', revision: sha }, dpl_Web0: { app: 'web', revision: oldSha } } }, /different commits/],
]) {
  test(`production stays untouched when ${title}`, async (t) => {
    const { world, release } = startProduction(t, overrides);
    const { error } = await release();
    assert.match(error.message, expected);
    assert.deepEqual(world.live, previousPair);
    assert.equal(world.pending.length, 1);
    assert.equal(world.tags.length, 1);
    assert.match(world.issues[0].body, /stopped before any domain moved/);
    assert.doesNotMatch(world.issues[0].body, /database keeps/);
  });
}

test('a migration failure moves no domain, warns about the ledger and leaks no credential', async (t) => {
  const { world, env, release } = startProduction(t, {
    fail: { 'node scripts/db/manual-prod.mjs': { stderr: 'PROD migration stopped at postgresql://postgres:hunter2@db.example/postgres' } },
  });
  const { error, output, caFileLeft } = await release();
  assert.match(error.message, /manual-prod\.mjs failed: PROD migration stopped/);
  assert.deepEqual(world.live, previousPair);
  assert.match(world.issues[0].body, /Read the live ledger before any retry/);
  const published = output + error.message + JSON.stringify(world.issues);
  assert.doesNotMatch(published, /hunter2|migration-password/);
  for (const name of PRODUCTION_SECRET_NAMES.filter((secret) => /TOKEN|PASSWORD|SECRET|URL/.test(secret))) {
    assert.ok(!published.includes(env[name]), name);
  }
  assert.equal(caFileLeft, false);
});

test('a broken previous app after the migrations stops the release and keeps the new schema', async (t) => {
  const { world, release } = startProduction(t);
  world.onRequest = () => {
    if (world.pending.length === 0) world.down.add(`api ${oldSha}`);
  };
  const { error } = await release();
  assert.match(error.message, /returned HTTP 500/);
  assert.deepEqual(world.live, previousPair);
  assert.match(world.issues[0].body, new RegExp(`database keeps the new migrations \\(${throughVersion}\\)`));
});

test('a staged failure promotes nothing', async (t) => {
  const { world, release } = startProduction(t, { down: new Set([`web ${sha}`]) });
  const { error } = await release();
  assert.match(error.message, /returned HTTP 500/);
  assert.ok(!world.commands.some((command) => command.startsWith('vercel promote')));
});

for (const [failure, expected] of [['step', /browser test as staff failed at: staff cannot collect cash\.$/], ['crash', /browser tests did not start/]]) {
  test(`a staged browser failure (${failure}) promotes nothing and publishes no browser output`, async (t) => {
    const { world, env, release } = startProduction(t, { fail: { 'browser pair-staged.vercel.app': failure } });
    const { error, output } = await release();
    assert.match(error.message, expected);
    assert.deepEqual(world.live, previousPair);
    assert.ok(!(output + JSON.stringify(world.issues)).includes(env.PROD_SMOKE_STAFF_PASSWORD));
  });
}

test('a browser failure on the live domains restores the previous pair', async (t) => {
  const { world, release } = startProduction(t, { fail: { [`browser ${domains.web}`]: 'step' } });
  const { state } = await release();
  assert.deepEqual(world.live, previousPair);
  assert.equal(state.restore.passed, true);
  assert.equal(world.tags.length, 1);
});

for (const [title, overrides, rolledBack] of [
  ['the API promotion reports a failure after it moved', { fail: { 'vercel promote prj_api': { moves: true } } }, ['vercel rollback prj_api']],
  ['the web promotion fails', { fail: { 'vercel promote prj_web': {} } }, ['vercel rollback prj_api']],
]) {
  test(`the previous pair is restored when ${title}`, async (t) => {
    const { world, release } = startProduction(t, overrides);
    const { state } = await release();
    assert.deepEqual(world.live, previousPair);
    assert.deepEqual(world.commands.filter((command) => command.includes('rollback')), rolledBack);
    assert.equal(state.restore.passed, true);
    assert.deepEqual(world.autoAssign, { api: false, web: false });
    assert.equal(world.tags.length, 1);
    assert.match(world.issues[0].body, /previous version is back[\s\S]*database keeps the new migrations/);
  });
}

test('a failure during the live watch restores the web first, then the API', async (t) => {
  let requests = 0;
  const { world, release } = startProduction(t);
  world.onRequest = (url) => {
    if (world.live.web !== newPair.web || url.pathname !== '/health/database') return;
    requests += 1;
    if (requests === 4) world.down.add(`api ${sha}`);
  };
  const { state } = await release();
  assert.match(state.steps.find(({ name }) => name === 'test-live').message, /stopped answering during the watch/);
  assert.deepEqual(world.commands.slice(-2), ['vercel rollback prj_web', 'vercel rollback prj_api']);
  assert.deepEqual(world.live, previousPair);
});

test('one failed request during the watch does not restore anything', async (t) => {
  let requests = 0;
  const { world, release } = startProduction(t);
  world.onRequest = (url) => {
    if (world.live.web !== newPair.web || url.pathname !== '/health/database') return;
    requests += 1;
    world.down = new Set(requests === 4 ? [`api ${sha}`] : []);
  };
  const { error } = await release();
  assert.equal(error, undefined);
  assert.deepEqual(world.live, newPair);
});

test('a failed restore raises an urgent alert and still restores the other app', async (t) => {
  const { world, release } = startProduction(t, { fail: { 'vercel rollback prj_web': {} } });
  world.onRequest = () => {
    if (world.live.web === newPair.web) world.down.add(`web ${sha}`);
  };
  const { error } = await release();
  assert.match(error.message, /not fully back\. web: vercel rollback failed/);
  assert.deepEqual(world.live, { api: previousPair.api, web: newPair.web });
  assert.match(world.issues[0].title, /^URGENT: /);
});

test('a retry after a restored release uses the same version and applies no migration twice', async (t) => {
  const { world, release } = startProduction(t, { fail: { 'vercel promote prj_web': {} } });
  await release();
  world.fail = {};
  const { error, state } = await release();
  assert.equal(error, undefined);
  assert.equal(state.tag, 'prod-v1.8.0');
  assert.deepEqual(state.sql.pending, []);
  assert.deepEqual(world.live, newPair);
  assert.deepEqual(world.tags.map(({ name }) => name), ['prod-v1.7.0', 'prod-v1.8.0']);
});

test('a failed record leaves the live release alone and a retry only publishes', async (t) => {
  const { world, release } = startProduction(t, { fail: { release: true } });
  await release();
  assert.deepEqual(world.live, newPair);
  assert.match(world.issues[0].body, /live and healthy, but its tag or record is missing/);
  const before = world.commands.length;
  world.fail = {};
  const { error, state } = await release();
  assert.equal(error, undefined);
  assert.equal(state.alreadyLive, true);
  assert.deepEqual(world.commands.slice(before), ['git rev-parse', browserCommand]);
  assert.equal(world.releases.length, 1);
  assert.equal(world.tags.length, 2);
});

test('no detail is sent to a public alert repository', async (t) => {
  const { world, release } = startProduction(t, { main: oldSha, opsPrivate: false });
  await assert.rejects(release(), /must be a private repository/);
  assert.deepEqual(world.issues, []);
});
