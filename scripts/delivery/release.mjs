import { appendFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { pathToFileURL } from 'node:url';

import { verifyMigrationTarget } from '../db/assert-target.mjs';
import { connectWithCa } from '../db/manual-prod.mjs';
import { redactSecrets } from '../db/redact.mjs';
import { backUpProduction, githubStore, productionSource } from '../db/release-backup.mjs';
import {
  computeNextProdTag,
  formatReleaseRecord,
  keepManualPromotion,
  readHttpStatus,
  readServedDeployment,
  readVercelBaseline,
  resolveVercelDeployment,
  runProdSmoke,
  verifyVercelAlias,
} from './prod-rollout.mjs';
import { assertProductionSecretsPresent, assertPromotionBaselineStable } from './release-guards.mjs';
import { runCommand, runJourneys } from './release-journeys.mts';
import { formatReadiness, readReadiness } from './release-readiness.mjs';

const repository = 'gymtracksaas/gymsas';
const githubApi = 'https://api.github.com';
const maxMessageLength = 500;
const watchMinutes = 5;
const watchIntervalMs = 15_000;
const settleMs = 30_000;
const apps = {
  api: { domain: 'api.gymtrack.space', project: 'VERCEL_API_PROJECT_ID', baseline: 'apiBaselineId', staged: 'stagedApiId' },
  web: { domain: 'www.gymtrack.space', project: 'VERCEL_WEB_PROJECT_ID', baseline: 'webBaselineId', staged: 'stagedWebId' },
};
const watchedUrls = [
  'https://www.gymtrack.space/',
  'https://api.gymtrack.space/health',
  'https://api.gymtrack.space/health/database',
];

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

async function github({ env, fetchImpl }, path, { token = env.GH_TOKEN, method = 'GET', body, optional = false } = {}) {
  const response = await fetchImpl(`${githubApi}${path}`, {
    method,
    headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json', ...(body && { 'Content-Type': 'application/json' }) },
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
    throw new Error('The live web and API come from different commits. Restore one matching pair before releasing.');
  }
  state.previousRevision = web.revision;
  state.alreadyLive = web.revision === state.sha;
  context.output('live', String(state.alreadyLive));
  if (state.alreadyLive) return `${state.tag} is already live. Only the last checks and the record remain.`;
  const readiness = await context.checkReadiness({ env, fetchImpl, run: context.run });
  context.log(formatReadiness(readiness));
  if (!readiness.ready) {
    throw new Error(`Not ready: ${readiness.rows.filter(({ passed }) => !passed).map(({ name, detail }) => `${name}: ${detail}`).join(' ')}`);
  }
  return `${state.tag} can start. All ${readiness.rows.length} readiness checks passed.`;
}

async function build(context, app, args = []) {
  const { env, fetchImpl, state } = context;
  const output = await vercel(context, app, ['deploy', '--prod', '--skip-domain', '--meta', `releaseSha=${state.sha}`, ...args]);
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
  const pair = await build(context, 'web', ['--env', `GYMTRACK_API_URL=${api.url}`]);
  const web = await build(context, 'web');
  Object.assign(target, {
    stagedApiId: api.id, stagedApiUrl: api.url, pairWebUrl: pair.url, stagedWebId: web.id, stagedWebUrl: web.url,
  });
  return 'Both builds are ready, with a test web build that calls the staged API. No domain moved.';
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

async function backup(context) {
  const { env, fetchImpl, state } = context;
  const url = env.PROD_MIGRATION_DATABASE_URL;
  verifyMigrationTarget('prod', { targetEnv: 'prod', migrationDatabaseUrl: url });
  state.backup = await withCaFile(context, (caFile) => context.backUp({
    source: productionSource({ url, caFile, openSql: () => connectWithCa({ url, ca: readFileSync(caFile, 'utf8') }) }),
    store: githubStore({ repository: env.OPS_REPOSITORY, token: env.OPS_TOKEN, fetchImpl }),
    recipient: env.BACKUP_PUBLIC_KEY,
    release: { tag: state.tag, sha: state.sha },
  }));
  const { name, tables, restoreSeconds, rehearsed } = state.backup;
  return `${name}: ${tables} tables restored and compared in ${restoreSeconds} s, ${rehearsed} migrations rehearsed on the copy, stored encrypted.`;
}

async function migrate(context) {
  const { env, fetchImpl, state } = context;
  if (!state.backup?.verified) throw new Error('Refusing migrations without a verified backup.');
  await withCaFile(context, async (caFile) => {
    state.migrationStarted = true;
    context.save();
    const output = await script(context, 'scripts/db/manual-prod.mjs', ['--ci-apply', '--release', state.tag, '--sha', state.sha, '--json'], {
      GYMTRACK_PROD_CI_APPLY: '1', MIGRATION_DATABASE_URL: env.PROD_MIGRATION_DATABASE_URL, MIGRATION_CA_FILE: caFile,
    });
    state.sql = JSON.parse(output.trim().split('\n').at(-1));
    context.save();
  });
  await script(context, 'scripts/db/verify-api-runtime.mjs', [`--catalog-version=${state.sql.throughVersion}`], {
    DATABASE_URL: env.PROD_RUNTIME_DATABASE_URL,
  });
  state.previousAppSmoke = await runProdSmoke({ mode: 'live', tag: state.tag, env, fetchImpl });
  return `${state.sql.pending.length} migrations applied, database at ${state.sql.throughVersion}. The previous app still works.`;
}

async function testStaged(context) {
  const { env, fetchImpl, run, directory, state } = context;
  state.stagedSmoke = await runProdSmoke({
    mode: 'staged', webUrl: state.vercel.stagedWebUrl, apiUrl: state.vercel.stagedApiUrl, tag: state.tag, env, fetchImpl,
  });
  state.stagedJourneys = await runJourneys({
    webUrl: state.vercel.pairWebUrl, bypass: env.VERCEL_WEB_PROTECTION_BYPASS_SECRET, output: join(directory, 'browser'), run,
  });
  return 'Both staged builds passed. In a browser, the owner and the staff account passed on the staged web and API together.';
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
  if (!state.stagedSmoke?.passed || !state.stagedJourneys?.passed) throw new Error('Refusing promotion without passing staged tests.');
  assertPromotionBaselineStable(state, await readVercelBaseline({ env, fetchImpl }));
  state.promotion = { requested: [] };
  await promoteApp(context, 'api');
  await promoteApp(context, 'web');
  return 'Both domains serve the new builds.';
}

async function watch({ fetchImpl, sleep }) {
  const rounds = (watchMinutes * 60_000) / watchIntervalMs;
  let failedBefore = new Set();
  for (let round = 1; round <= rounds; round += 1) {
    const statuses = await Promise.all(watchedUrls.map(async (url) => [url, await readHttpStatus({ url, fetchImpl })]));
    const failed = new Set(statuses.filter(([, status]) => status !== 200).map(([url]) => url));
    const repeated = [...failed].filter((url) => failedBefore.has(url));
    if (repeated.length > 0) throw new Error(`Production stopped answering during the watch: ${repeated.join(', ')}.`);
    failedBefore = failed;
    if (round < rounds) await sleep(watchIntervalMs);
  }
  return { minutes: watchMinutes, rounds };
}

async function testLive(context) {
  const { env, fetchImpl, run, sleep, directory, state } = context;
  state.liveSmoke = await runProdSmoke({ mode: 'live', tag: state.tag, env, fetchImpl });
  state.liveJourneys = await runJourneys({ webUrl: `https://${apps.web.domain}`, output: join(directory, 'browser'), run });
  state.watch = await watch({ fetchImpl, sleep });
  for (const { domain, baseline, staged } of Object.values(apps)) {
    const expected = state.alreadyLive ? state.vercel[baseline] : state.vercel[staged];
    if (await readServedDeployment({ domain, env, fetchImpl }) !== expected) throw new Error(`${domain} moved during the watch.`);
  }
  state.live = true;
  return `Live checks and browser tests passed, and production stayed healthy for ${watchMinutes} minutes.`;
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
  state.published = true;
  return `${state.tag} is tagged and its record is published.`;
}

async function restoreApp(context, app) {
  const { env, fetchImpl, sleep, state } = context;
  const { domain, project, baseline } = apps[app];
  if (await readServedDeployment({ domain, env, fetchImpl }) !== state.vercel[baseline]) {
    await vercel(context, app, ['rollback', state.vercel[baseline]]);
    await verifyVercelAlias({ domain, expectedId: state.vercel[baseline], env, fetchImpl, sleep });
  }
  await keepManualPromotion({ projectId: env[project], env, fetchImpl });
}

async function restore(context) {
  const { env, fetchImpl, sleep, state } = context;
  if (!state.promotion?.requested.length || state.live) return 'Nothing to restore.';
  state.restore = { passed: false };
  context.save();
  const moved = ['web', 'api'].filter((app) => state.promotion.requested.includes(app));
  for (let round = 1; round <= 2; round += 1) {
    const failures = [];
    for (const app of moved) {
      try {
        await restoreApp(context, app);
      } catch (error) {
        failures.push(`${app}: ${safeMessage(error, env)}`);
      }
    }
    if (failures.length > 0 && round === 2) throw new Error(`The previous version is not fully back. ${failures.join(' ')}`);
    await sleep(settleMs);
  }
  for (const { domain, baseline } of Object.values(apps)) {
    if (await readServedDeployment({ domain, env, fetchImpl }) !== state.vercel[baseline]) {
      throw new Error(`${domain} does not serve the previous version.`);
    }
  }
  state.restore = { passed: (await runProdSmoke({ mode: 'live', tag: state.tag, env, fetchImpl })).passed };
  return 'The previous web and API builds serve production again and passed the live checks.';
}

export function describeOutcome(state) {
  if (state.published) return { failed: false, text: `${state.tag} is live and recorded.` };
  if (state.live) return { failed: true, text: `${state.tag} is live and healthy, but its tag or record is missing. Run the failed job again.` };
  if (state.alreadyLive) {
    return { failed: true, urgent: true, text: `${state.tag} was already live, and its live checks fail now. Nothing was restored. Look at production now.` };
  }
  const database = state.sql?.pending.length
    ? ` The database keeps the new migrations (${state.sql.throughVersion}). Never undo them by hand.`
    : state.migrationStarted && !state.sql ? ' A migration stopped part-way or its result is unknown. Read the live ledger before any retry.' : '';
  if (state.restore?.passed) return { failed: true, text: `The release failed. The previous version is back in production.${database}` };
  if (state.promotion?.requested.length) {
    return { failed: true, urgent: true, text: `The release failed and the previous version is NOT confirmed. Restore both apps in Vercel now.${database}` };
  }
  return { failed: true, text: `The release stopped before any domain moved. Users still have the previous version.${database}` };
}

export function formatReport(state, env) {
  const { text } = describeOutcome(state);
  const row = ({ name, status, message }) => `| ${name} | ${status} | ${(message ?? '').replaceAll('|', '\\|')} |`;
  return [
    `## Production release ${state.tag ?? ''}`.trim(), '', text, '',
    '| Step | Result | Detail |', '|---|---|---|', ...state.steps.map(row), '',
    `Commit \`${state.sha}\`, run ${env.PIPELINE_URL ?? 'unknown'}`, '',
  ].join('\n');
}

async function report(context) {
  const { env, state } = context;
  const text = formatReport(state, env);
  context.log(text);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, text);
  const { failed, urgent } = describeOutcome(state);
  if (!failed) return;
  const token = env.OPS_TOKEN;
  if (!token || !env.OPS_REPOSITORY) throw new Error('No alert was sent: OPS_REPOSITORY or OPS_TOKEN is missing.');
  const target = await github(context, `/repos/${env.OPS_REPOSITORY}`, { token });
  if (target.private !== true) throw new Error('No alert was sent: OPS_REPOSITORY must be a private repository.');
  await github(context, `/repos/${env.OPS_REPOSITORY}/issues`, {
    token, method: 'POST', body: { title: `${urgent ? 'URGENT: ' : ''}Production release ${state.tag ?? state.sha} failed`, body: text },
  });
}

const phases = { check, stage, backup, migrate, 'test-staged': testStaged, promote, 'test-live': testLive, publish, restore };

export async function runPhase(name, {
  env = process.env, run = runCommand, fetchImpl = fetch, sleep = delay, log = console.log, backUp = backUpProduction,
  checkReadiness = readReadiness,
} = {}) {
  if (name !== 'report' && !Object.hasOwn(phases, name)) {
    throw new Error(`Usage: release.mjs <${[...Object.keys(phases), 'report'].join('|')}>`);
  }
  const directory = join(env.RUNNER_TEMP, 'release-state');
  const path = join(directory, 'release.json');
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  let state;
  try {
    state = JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    state = { sha: env.GITHUB_SHA, pipelineUrl: env.PIPELINE_URL ?? null, steps: [] };
  }
  const save = () => writeFileSync(path, JSON.stringify(state, null, 2), { mode: 0o600 });
  const output = (key, value) => {
    if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `${key}=${value}\n`);
  };
  const context = { env, run, fetchImpl, sleep, log, backUp, checkReadiness, state, save, output, directory };
  if (name === 'report') return report(context);
  const step = { name, status: 'interrupted' };
  state.steps.push(step);
  save();
  try {
    step.message = await phases[name](context);
    step.status = 'passed';
    log(step.message);
  } catch (error) {
    step.status = 'failed';
    step.message = safeMessage(error, env);
    throw new Error(step.message, { cause: error });
  } finally {
    save();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runPhase(process.argv[2]);
  } catch (error) {
    console.error(`::error title=Production release::${safeMessage(error, process.env)}`);
    process.exitCode = 1;
  }
}
