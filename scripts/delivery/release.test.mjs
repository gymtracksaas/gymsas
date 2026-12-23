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
const releaseSteps = ['check', 'stage', 'migrate', 'promote', 'test-live', 'publish'];
const onlyForNewCode = new Set(['stage', 'migrate', 'promote']);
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
    releases: [], commands: [], down: new Set(), fail: {},
    ...overrides,
  };
  const env = {
    ...Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, `${name}-value`])),
    VERCEL_API_PROJECT_ID: 'prj_api', VERCEL_WEB_PROJECT_ID: 'prj_web', VERCEL_ORG_ID: 'team_1',
    PROD_MIGRATION_DATABASE_URL: `postgresql://postgres.jxjdgoleefgdqlfpjsji:migration-password@${registry.prod.poolerHost}:5432/postgres`,
    GH_TOKEN: 'gh', GITHUB_SHA: sha, PIPELINE_URL: 'https://example.test/run',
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
        assert.ok(args.includes('--prod') && args.includes('--skip-domain'));
        world.deployments[`dpl_${app}_New`] = { app, revision: args[args.indexOf('--meta') + 1].split('=')[1] };
        return { code: 0, stdout: `building\nhttps://${app}-staged.vercel.app\n`, stderr: '' };
      }
      world.live[app] = args[1];
      if (args[0] === 'promote') world.autoAssign[app] = true;
      return { code: 0, stdout: '', stderr: '' };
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

  const application = (url) => {
    const app = appOf(url.hostname);
    if (world.down.has(`${app} ${revisionOf(app)}`)) return new Response('', { status: 500 });
    if (url.pathname === '/dashboard/members') return new Response('', { status: 307, headers: { location: '/login' } });
    return new Response('', { status: url.pathname === '/v1/me/context' ? 401 : 200 });
  };

  const fetchImpl = async (input, init = {}) => {
    const url = new URL(input);
    if (url.hostname === 'api.github.com') return github(url.pathname + url.search, init);
    if (url.hostname === 'api.vercel.com') return vercelApi(url.pathname + url.search, init);
    world.onRequest?.(url, world);
    return application(url);
  };

  const checkReadiness = async () => {
    const passed = !world.fail.readiness;
    return { ready: passed, rows: [{ name: 'Vercel settings', passed, detail: passed ? 'fine' : 'Missing in Vercel production: api DATABASE_URL.' }] };
  };

  let runs = 0;
  const release = async () => {
    runs += 1;
    const runnerTemp = join(directory, String(runs));
    const lines = [];
    const summary = join(directory, `summary-${runs}`);
    const options = {
      env: { ...env, RUNNER_TEMP: runnerTemp, GITHUB_STEP_SUMMARY: summary }, run, fetchImpl, sleep: async () => {},
      log: (line) => lines.push(line), checkReadiness,
    };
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
    return {
      error, options, state: JSON.parse(readFileSync(statePath, 'utf8')), output: lines.join('\n'), summary: readFileSync(summary, 'utf8'),
      caFileLeft: existsSync(join(runnerTemp, 'release-state/prod-ca.pem')),
    };
  };
  return { world, env, release };
}

const previousPair = { api: 'dpl_Api0', web: 'dpl_Web0' };
const newPair = { api: 'dpl_api_New', web: 'dpl_web_New' };
const promotions = ({ commands }) => commands.filter((command) => command.startsWith('vercel promote'));

test('a release builds both apps, migrates, moves the API then the web, checks them and tags last', async (t) => {
  const { world, release } = startProduction(t);
  const { error, caFileLeft, summary } = await release();
  assert.equal(error, undefined);
  assert.deepEqual(world.commands, [
    'git rev-parse', 'vercel deploy prj_api', 'vercel deploy prj_web',
    'node scripts/db/manual-prod.mjs', 'node scripts/db/verify-api-runtime.mjs',
    'vercel promote prj_api', 'vercel promote prj_web',
  ]);
  assert.deepEqual(world.live, newPair);
  assert.deepEqual(world.autoAssign, { api: false, web: false });
  assert.deepEqual(world.tags.at(-1), { name: 'prod-v1.8.0', sha });
  assert.match(world.releases[0].body, /dpl_api_New[\s\S]*PASSED/);
  assert.match(summary, /Builds before this release: web dpl_Web0, API dpl_Api0/);
  assert.equal(caFileLeft, false);
});

for (const [title, overrides, expected] of [
  ['the API build fails', { fail: { 'build api': true } }, /staged api build is not a ready/],
  ['the web build fails', { fail: { 'vercel deploy prj_web': {} } }, /vercel deploy failed for the web/],
  ['production is not ready', { fail: { readiness: true } }, /Not ready: Vercel settings: Missing in Vercel production: api DATABASE_URL/],
  ['main moved', { main: oldSha }, /main moved/],
  ['the live pair is mixed', { deployments: { dpl_Api0: { app: 'api', revision: sha }, dpl_Web0: { app: 'web', revision: oldSha } } }, /different commits/],
]) {
  test(`production stays untouched when ${title}`, async (t) => {
    const { world, release } = startProduction(t, overrides);
    const { error, summary } = await release();
    assert.match(error.message, expected);
    assert.match(summary, /FAILED/);
    assert.deepEqual(world.live, previousPair);
    assert.equal(world.pending.length, 1);
    assert.equal(world.tags.length, 1);
  });
}

test('a migration failure moves no domain, creates no tag and leaks no credential', async (t) => {
  const { world, env, release } = startProduction(t, {
    fail: { 'node scripts/db/manual-prod.mjs': { stderr: 'PROD migration stopped at postgresql://postgres:hunter2@db.example/postgres' } },
  });
  const { error, output, summary, caFileLeft } = await release();
  assert.match(error.message, /manual-prod\.mjs failed: PROD migration stopped/);
  assert.deepEqual(world.live, previousPair);
  assert.deepEqual(promotions(world), []);
  assert.equal(world.tags.length, 1);
  const published = output + error.message + summary;
  assert.doesNotMatch(published, /hunter2|migration-password/);
  for (const name of PRODUCTION_SECRET_NAMES.filter((secret) => /TOKEN|URL/.test(secret))) {
    assert.ok(!published.includes(env[name]), name);
  }
  assert.equal(caFileLeft, false);
});

test('a previous app that breaks after the migrations stops the release before any domain moves', async (t) => {
  const { world, release } = startProduction(t);
  world.onRequest = () => {
    if (world.pending.length === 0) world.down.add(`api ${oldSha}`);
  };
  const { error } = await release();
  assert.match(error.message, /returned HTTP 500/);
  assert.deepEqual(world.live, previousPair);
  assert.deepEqual(promotions(world), []);
  assert.equal(world.tags.length, 1);
});

for (const [title, overrides, live] of [
  ['the API promotion fails', { fail: { 'vercel promote prj_api': {} } }, previousPair],
  ['the web promotion fails', { fail: { 'vercel promote prj_web': {} } }, { api: newPair.api, web: previousPair.web }],
  ['the live check fails', { down: new Set([`web ${sha}`]) }, newPair],
]) {
  test(`no version is tagged and the previous builds are named when ${title}`, async (t) => {
    const { world, release } = startProduction(t, overrides);
    const { error, summary } = await release();
    assert.match(error.message, /Builds before this release: web dpl_Web0, API dpl_Api0\. Follow "Failure and containment"/);
    assert.match(summary, /FAILED: .*dpl_Web0/);
    assert.deepEqual(world.live, live);
    assert.equal(world.tags.length, 1);
    assert.equal(world.releases.length, 0);
  });
}

test('steps refuse to run before the ones they depend on', async (t) => {
  const { world, release } = startProduction(t, { fail: { 'vercel deploy prj_web': {} } });
  const { options } = await release();
  for (const [step, expected] of [['migrate', /before both builds are ready/], ['promote', /before the database step/], ['publish', /not live/]]) {
    await assert.rejects(runPhase(step, options), expected);
  }
  assert.equal(world.pending.length, 1);
  assert.deepEqual(world.live, previousPair);
});

test('one failed request on the live domains does not stop the release', async (t) => {
  let requests = 0;
  const { world, release } = startProduction(t);
  world.onRequest = (url) => {
    if (world.live.web !== newPair.web) return;
    if (url.pathname === '/health/database') requests += 1;
    world.down = new Set(url.pathname === '/health/database' && requests === 1 ? [`api ${sha}`] : []);
  };
  const { error } = await release();
  assert.equal(error, undefined);
  assert.equal(requests, 2);
  assert.deepEqual(world.live, newPair);
});

test('a retry after the domains were put back uses the same version and applies no migration twice', async (t) => {
  const { world, release } = startProduction(t, { fail: { 'vercel promote prj_web': {} } });
  await release();
  world.fail = {};
  world.live = { ...previousPair };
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
  const before = world.commands.length;
  world.fail = {};
  const { error, state } = await release();
  assert.equal(error, undefined);
  assert.equal(state.alreadyLive, true);
  assert.deepEqual(world.commands.slice(before), ['git rev-parse']);
  assert.equal(world.releases.length, 1);
  assert.equal(world.tags.length, 2);
});
