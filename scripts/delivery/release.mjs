import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { redactSecrets } from '../db/redact.mjs';
import {
  checkPublicHealth,
  computeNextProdTag,
  formatReleaseRecord,
  keepManualPromotion,
  readServedDeployment,
  readVercelBaseline,
  resolveVercelDeployment,
  runCommand,
  verifyVercelAlias,
} from './prod-rollout.mjs';
import { assertProductionSecretsPresent, assertPromotionBaselineStable } from './release-guards.mjs';
import { formatReadiness, readReadiness } from './release-readiness.mjs';

const repository = 'gymtracksaas/gymsas';
const githubApi = 'https://api.github.com';
const maxMessageLength = 500;
const apps = {
  api: { domain: 'api.gymtrack.space', project: 'VERCEL_API_PROJECT_ID', baseline: 'apiBaselineId', staged: 'stagedApiId' },
  web: { domain: 'www.gymtrack.space', project: 'VERCEL_WEB_PROJECT_ID', baseline: 'webBaselineId', staged: 'stagedWebId' },
};

function safeMessage(error, env) {
  const text = redactSecrets(error?.message ?? 'Unknown failure.', env).replace(/\s+/g, ' ').trim();
  return text.length > maxMessageLength ? `${text.slice(0, maxMessageLength)}…` : text;
}

async function script({ run, env }, path, args, extra) {
  const result = await run(process.execPath, [path, ...args], { env: extra });
  if (result.code !== 0) {
    throw new Error(`${path} failed: ${redactSecrets(result.stderr, { ...env, ...extra }).trim().split('\n').at(-1) || 'no message'}`);
  }
  return result.stdout;
}

async function vercel({ run, env }, app, args) {
  const { code, stdout } = await run('vercel', [...args, '--yes', `--token=${env.VERCEL_TOKEN}`], {
    env: { VERCEL_ORG_ID: env.VERCEL_ORG_ID, VERCEL_PROJECT_ID: env[apps[app].project] },
  });
  if (code !== 0) throw new Error(`vercel ${args[0]} failed for the ${app} project. Open the project in Vercel for its log.`);
  return stdout;
}

async function github({ env, fetchImpl }, path, { method = 'GET', body, optional = false } = {}) {
  const response = await fetchImpl(`${githubApi}${path}`, {
    method,
    headers: { Authorization: `Bearer ${env.GH_TOKEN}`, Accept: 'application/vnd.github+json', ...(body && { 'Content-Type': 'application/json' }) },
    ...(body && { body: JSON.stringify(body) }),
  });
  if (optional && response.status === 404) return null;
  if (!response.ok) throw new Error(`GitHub ${method} ${path.split('?')[0]} failed with HTTP ${response.status}.`);
  return response.json();
}

async function readTags(context) {
  const tags = [];
  for (let page = 1; ; page += 1) {
    const batch = await github(context, `/repos/${repository}/tags?per_page=100&page=${page}`);
    tags.push(...batch.map(({ name, commit }) => ({ name, commit: { id: commit.sha } })));
    if (batch.length < 100) return tags;
  }
}

const previousBuilds = ({ vercel: { webBaselineId, apiBaselineId } }) => `Builds before this release: web ${webBaselineId}, API ${apiBaselineId}.`;

async function check(context) {
  const { env, fetchImpl, state } = context;
  assertProductionSecretsPresent(env);
  const { stdout } = await context.run('git', ['rev-parse', 'HEAD']);
  const main = await github(context, `/repos/${repository}/commits/main`);
  if (stdout.trim() !== state.sha || main.sha !== state.sha) {
    throw new Error('main moved after this run started. Release the newest main commit instead.');
  }
  state.tag = computeNextProdTag(await readTags(context), state.sha).tag;
  state.vercel = await readVercelBaseline({ env, fetchImpl });
  const [web, api] = await Promise.all([state.vercel.webBaselineId, state.vercel.apiBaselineId]
    .map((id) => resolveVercelDeployment({ id, env, fetchImpl })));
  if (web.revision !== api.revision) {
    throw new Error('The live web and API come from different commits. Bring back one matching pair in Vercel before releasing.');
  }
  state.alreadyLive = web.revision === state.sha;
  context.output('live', String(state.alreadyLive));
  if (state.alreadyLive) return `${state.tag} is already live. Only the last checks and the record remain.`;
  const readiness = await context.checkReadiness({ env, fetchImpl, run: context.run });
  context.log(formatReadiness(readiness));
  if (!readiness.ready) {
    throw new Error(`Not ready: ${readiness.rows.filter(({ passed }) => !passed).map(({ name, detail }) => `${name}: ${detail}`).join(' ')}`);
  }
  return `${state.tag} can start. ${previousBuilds(state)}`;
}

async function build(context, app) {
  const { env, fetchImpl, state } = context;
  const output = await vercel(context, app, ['deploy', '--prod', '--skip-domain', '--meta', `releaseSha=${state.sha}`]);
  const url = output.trim().split('\n').at(-1);
  const deployment = await resolveVercelDeployment({ url, env, fetchImpl });
  if (deployment.readyState !== 'READY' || deployment.target !== 'production' || deployment.revision !== state.sha) {
    throw new Error(`The staged ${app} build is not a ready production build of ${state.sha}.`);
  }
  return deployment;
}

async function stage(context) {
  const { vercel: target } = context.state;
  const api = await build(context, 'api');
  const web = await build(context, 'web');
  Object.assign(target, { stagedApiId: api.id, stagedWebId: web.id });
  return `Both builds are ready: web ${web.id}, API ${api.id}. No domain moved.`;
}

async function withCaFile({ env, directory }, use) {
  const caFile = join(directory, 'prod-ca.pem');
  writeFileSync(caFile, Buffer.from(env.PROD_MIGRATION_CA_PEM_B64, 'base64'), { mode: 0o600 });
  try {
    return await use(caFile);
  } finally {
    rmSync(caFile, { force: true });
  }
}

async function migrate(context) {
  const { env, fetchImpl, sleep, state } = context;
  if (!state.vercel?.stagedApiId || !state.vercel.stagedWebId) throw new Error('Refusing migrations before both builds are ready.');
  await withCaFile(context, async (caFile) => {
    const output = await script(context, 'scripts/db/manual-prod.mjs', ['--ci-apply', '--release', state.tag, '--sha', state.sha, '--json'], {
      GYMTRACK_PROD_CI_APPLY: '1', MIGRATION_DATABASE_URL: env.PROD_MIGRATION_DATABASE_URL, MIGRATION_CA_FILE: caFile,
    });
    state.sql = JSON.parse(output.trim().split('\n').at(-1));
  });
  await script(context, 'scripts/db/verify-api-runtime.mjs', [`--catalog-version=${state.sql.throughVersion}`], {
    DATABASE_URL: env.PROD_RUNTIME_DATABASE_URL,
  });
  await checkPublicHealth({ fetchImpl, sleep });
  state.migrated = true;
  return `${state.sql.pending.length} migrations applied, database at ${state.sql.throughVersion}. The previous app still answers.`;
}

async function promoteApp(context, app) {
  const { env, fetchImpl, sleep, state } = context;
  const { domain, project, staged } = apps[app];
  state.promotion.requested.push(app);
  context.save();
  await vercel(context, app, ['promote', state.vercel[staged]]);
  await verifyVercelAlias({ domain, expectedId: state.vercel[staged], env, fetchImpl, sleep });
  await keepManualPromotion({ projectId: env[project], env, fetchImpl });
}

async function promote(context) {
  const { env, fetchImpl, state } = context;
  if (!state.migrated) throw new Error('Refusing promotion before the database step passed.');
  assertPromotionBaselineStable(state, await readVercelBaseline({ env, fetchImpl }));
  state.promotion = { requested: [] };
  await promoteApp(context, 'api');
  await promoteApp(context, 'web');
  return `Both domains serve the new builds: API ${state.vercel.stagedApiId}, web ${state.vercel.stagedWebId}.`;
}

async function testLive(context) {
  const { env, fetchImpl, sleep, state } = context;
  await checkPublicHealth({ fetchImpl, sleep });
  for (const { domain, baseline, staged } of Object.values(apps)) {
    const expected = state.alreadyLive ? state.vercel[baseline] : state.vercel[staged];
    if (await readServedDeployment({ domain, env, fetchImpl }) !== expected) throw new Error(`${domain} does not serve this release.`);
  }
  state.live = true;
  return 'The login page, the access rules, the API and the database answer on the live domains.';
}

async function publish(context) {
  const { state } = context;
  if (!state.live) throw new Error('Refusing to publish a release that is not live.');
  const tag = await github(context, `/repos/${repository}/git/ref/tags/${state.tag}`, { optional: true });
  if (tag && tag.object.sha !== state.sha) throw new Error(`${state.tag} already points to another commit.`);
  if (!tag) {
    await github(context, `/repos/${repository}/git/refs`, { method: 'POST', body: { ref: `refs/tags/${state.tag}`, sha: state.sha } });
  }
  if (!await github(context, `/repos/${repository}/releases/tags/${state.tag}`, { optional: true })) {
    await github(context, `/repos/${repository}/releases`, {
      method: 'POST',
      body: { tag_name: state.tag, name: `GymTrack ${state.tag}`, body: formatReleaseRecord(state), generate_release_notes: true },
    });
  }
  return `${state.tag} is tagged and its record is published.`;
}

const phases = { check, stage, migrate, promote, 'test-live': testLive, publish };

export async function runPhase(name, {
  env = process.env, run = runCommand, fetchImpl = fetch, sleep = delay, log = console.log, checkReadiness = readReadiness,
} = {}) {
  if (!Object.hasOwn(phases, name)) throw new Error(`Usage: release.mjs <${Object.keys(phases).join('|')}>`);
  const directory = join(env.RUNNER_TEMP, 'release-state');
  const path = join(directory, 'release.json');
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  let state;
  try {
    state = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { sha: env.GITHUB_SHA, pipelineUrl: env.PIPELINE_URL ?? null };
  }
  const save = () => writeFileSync(path, JSON.stringify(state, null, 2), { mode: 0o600 });
  const output = (key, value) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  const summarize = (result, message) => {
    if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `- **${name}** ${result}: ${message}\n`);
  };
  try {
    const message = await phases[name]({ env, run, fetchImpl, sleep, log, checkReadiness, state, save, output, directory });
    log(message);
    summarize('passed', message);
  } catch (error) {
    const recovery = state.promotion && !state.live
      ? ` A domain may have moved. ${previousBuilds(state)} Follow "Failure and containment" in docs/production/rollout.md.` : '';
    const message = `${safeMessage(error, env)}${recovery}`;
    summarize('FAILED', message);
    throw new Error(message, { cause: error });
  } finally {
    save();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runPhase(process.argv[2]);
  } catch (error) {
    console.error(`::error title=Production release::${error.message}`);
    process.exitCode = 1;
  }
}
