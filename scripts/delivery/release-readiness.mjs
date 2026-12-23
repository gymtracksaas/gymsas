import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readAppliedHistory, verifyLivePreconditions } from '../db/apply-cutover-prefix.mjs';
import { verifyMigrationTarget } from '../db/assert-target.mjs';
import { buildMigrationPlan } from '../db/cutover-plan.mjs';
import { connectWithCa } from '../db/manual-prod.mjs';
import { redactSecrets } from '../db/redact.mjs';
import { isBackupKey } from '../db/release-backup.mjs';
import { unreviewedRisks } from '../db/reviewed-migrations.mjs';
import { registeredMigrationVersions } from '../db/verify-state.mjs';
import { readHttpStatus, readProductionVariables, readVercelBaseline, resolveVercelDeployment, signInToProduction } from './prod-rollout.mjs';
import { runCommand } from './release-journeys.mts';

const liveWeb = 'https://www.gymtrack.space';
const liveApi = 'https://api.gymtrack.space';
const mailVariables = ['RESEND_API_KEY', 'MAIL_FROM', 'MAIL_LOGIN_URL'];
const requiredVariables = {
  web: ['GYMTRACK_API_PROTECTION_BYPASS_SECRET', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'],
  api: ['CORS_ALLOWED_ORIGINS', 'DATABASE_URL', 'RBAC_CUSTOM_ROLE_ACTIONS', 'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_URL'],
};

const need = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function checkVercel({ env, fetchImpl }) {
  const { webBaselineId, apiBaselineId } = await readVercelBaseline({ env, fetchImpl });
  const [web, api] = await Promise.all([webBaselineId, apiBaselineId].map((id) => resolveVercelDeployment({ id, env, fetchImpl })));
  need(web.revision && web.revision === api.revision, 'The live web and API come from different commits.');
  return { web, api };
}

async function checkSettings({ env, fetchImpl }, wanted) {
  const missing = [];
  for (const [app, names] of Object.entries(wanted)) {
    const present = await readProductionVariables({ projectId: env[`VERCEL_${app.toUpperCase()}_PROJECT_ID`], env, fetchImpl });
    missing.push(...names.filter((name) => !present.includes(name)).map((name) => `${app} ${name}`));
  }
  need(missing.length === 0, `Missing in Vercel production: ${missing.join(', ')}.`);
}

async function checkProtection({ env, fetchImpl }, { web, api }) {
  for (const [url, secret] of [[`${web.url}/login`, env.VERCEL_WEB_PROTECTION_BYPASS_SECRET], [`${api.url}/health`, env.VERCEL_API_PROTECTION_BYPASS_SECRET]]) {
    const read = async (headers) => (await fetchImpl(url, { redirect: 'manual', headers, signal: AbortSignal.timeout(15_000) })).status;
    need([302, 401, 403].includes(await read({})), 'A Vercel deployment address is open without its protection secret.');
    need(await read({ 'x-vercel-protection-bypass': secret }) === 200, 'A Vercel protection secret does not open its deployment.');
  }
}

async function checkLiveApp({ fetchImpl }) {
  const urls = [`${liveWeb}/`, `${liveApi}/health`, `${liveApi}/health/database`];
  const statuses = await Promise.all(urls.map((url) => readHttpStatus({ url, fetchImpl })));
  const failed = urls.filter((_, index) => statuses[index] !== 200);
  need(failed.length === 0, `Not healthy: ${failed.join(', ')}.`);
}

async function checkDatabase({ env, openSql, manifest, creatorContract }) {
  const url = env.PROD_MIGRATION_DATABASE_URL;
  verifyMigrationTarget('prod', { targetEnv: 'prod', migrationDatabaseUrl: url });
  const sql = openSql({ url, ca: Buffer.from(env.PROD_MIGRATION_CA_PEM_B64, 'base64').toString('utf8') });
  try {
    return await sql.begin('isolation level repeatable read read only', async (connection) => {
      const history = await readAppliedHistory(connection);
      const plan = buildMigrationPlan({ manifest, appliedHistory: history, throughVersion: registeredMigrationVersions().at(-1) });
      const refused = unreviewedRisks(plan.pending);
      need(refused.length === 0, `Unreviewed SQL: ${refused.map(({ name, label }) => `${name} (${label})`).join(', ')}.`);
      await verifyLivePreconditions({ connection, plan, appliedHistory: history, creatorContract, environment: 'prod' });
      return { head: history.at(-1), pending: plan.pending.length };
    });
  } finally {
    await sql.end({ timeout: 5 });
  }
}

async function checkRuntime({ env, run }, { head }) {
  const { code } = await run(process.execPath, ['scripts/db/verify-api-runtime.mjs', `--catalog-version=${head}`], {
    env: { DATABASE_URL: env.PROD_RUNTIME_DATABASE_URL },
  });
  need(code === 0, 'The API database role or the database clock is not as reviewed.');
}

async function checkTestGym({ env, fetchImpl }) {
  const readAccount = async (name) => {
    const token = await signInToProduction({
      email: env[`PROD_SMOKE_${name}_EMAIL`], password: env[`PROD_SMOKE_${name}_PASSWORD`], env, fetchImpl,
    });
    const headers = { Authorization: `Bearer ${token}` };
    const response = await fetchImpl(`${liveApi}/v1/me/context`, { headers });
    need(response.ok, `The ${name.toLowerCase()} test account cannot open the app (HTTP ${response.status}).`);
    const { organizations = [], platformAdmin } = await response.json();
    need(platformAdmin === false, `The ${name.toLowerCase()} test account must not be a platform admin.`);
    need(organizations.length === 1 && organizations[0].status === 'active' && organizations[0].sites.length === 1,
      `The ${name.toLowerCase()} test account needs exactly one active gym with one site.`);
    return { gym: organizations[0], headers };
  };
  const owner = await readAccount('OWNER');
  const staff = await readAccount('STAFF');
  need(owner.gym.role === 'owner', 'The owner test account is not the owner of the test gym.');
  need(owner.gym.cashPinRequired === false, 'The test gym must not require a cash code.');
  need(staff.gym.id === owner.gym.id && staff.gym.sites[0].id === owner.gym.sites[0].id, 'Both test accounts must use the same gym and site.');
  const permissions = staff.gym.customRole?.permissions ?? [];
  need(staff.gym.role === 'custom' && permissions.includes('members.read')
    && permissions.every((key) => key.endsWith('.read') && !key.startsWith('payments.')),
    'The staff test account needs a custom role with members.read, only read access and nothing about payments.');
  const plans = await fetchImpl(`${liveApi}/membership-plans?limit=100&offset=0&isActive=true`, {
    headers: { ...owner.headers, 'x-organization-id': owner.gym.id },
  });
  need(plans.ok, `The plans of the test gym cannot be read (HTTP ${plans.status}).`);
  const { items = [] } = await plans.json();
  need(items.length === 1 && Number(items[0].price) > 0, 'The test gym needs exactly one active plan, with a price.');
}

async function checkPrivateStore({ env, fetchImpl }) {
  need(isBackupKey(env.BACKUP_PUBLIC_KEY), 'BACKUP_PUBLIC_KEY must be one age public key (age1...).');
  const read = (path) => fetchImpl(`https://api.github.com/repos/${env.OPS_REPOSITORY}${path}`, {
    headers: { Authorization: `Bearer ${env.OPS_TOKEN}`, Accept: 'application/vnd.github+json' },
  });
  const repository = await read('');
  need(repository.ok, `OPS_TOKEN cannot read OPS_REPOSITORY (HTTP ${repository.status}).`);
  need((await repository.json()).private === true, 'OPS_REPOSITORY must be a private repository.');
  need((await read('/commits?per_page=1')).ok, 'OPS_REPOSITORY needs at least one commit, and OPS_TOKEN needs access to its contents.');
  need((await read('/issues?per_page=1')).ok, 'OPS_TOKEN needs access to the issues of OPS_REPOSITORY.');
}

const readManifest = () => JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));

export async function readReadiness({
  env = process.env, fetchImpl = fetch, run = runCommand, openSql = connectWithCa, manifest = readManifest(), creatorContract = 'prod',
} = {}) {
  const context = { env, fetchImpl, run, openSql, manifest, creatorContract };
  const rows = [];
  const found = {};
  const check = async (name, secrets, action) => {
    try {
      const missing = secrets.filter((secret) => !env[secret]?.trim());
      need(missing.length === 0, `Not set: ${missing.join(', ')}.`);
      rows.push({ name, passed: true, detail: await action() });
    } catch (error) {
      const text = redactSecrets(error.operatorMessage ?? error.message ?? 'Unknown failure.', env).replace(/\s+/g, ' ');
      rows.push({ name, passed: false, detail: text });
    }
  };
  const vercelSecrets = ['VERCEL_TOKEN', 'VERCEL_ORG_ID', 'VERCEL_WEB_PROJECT_ID', 'VERCEL_API_PROJECT_ID'];
  await check('Vercel projects', vercelSecrets, async () => {
    found.live = await checkVercel(context);
    return 'Automatic domains are off, no deploy hooks, live web and API match';
  });
  await check('Vercel settings', vercelSecrets, async () => {
    await checkSettings(context, requiredVariables);
    return 'Every required variable name exists';
  });
  await check('Vercel protection', ['VERCEL_WEB_PROTECTION_BYPASS_SECRET', 'VERCEL_API_PROTECTION_BYPASS_SECRET'], async () => {
    need(found.live, 'Not checked: the Vercel projects could not be read.');
    await checkProtection(context, found.live);
    return 'Closed to visitors, open with both secrets';
  });
  await check('Live app', [], async () => {
    await checkLiveApp(context);
    return 'Web, API and database answer';
  });
  await check('Database and migrations', ['PROD_MIGRATION_DATABASE_URL', 'PROD_MIGRATION_CA_PEM_B64'], async () => {
    found.database = await checkDatabase(context);
    return `Schema as reviewed at ${found.database.head}, ${found.database.pending} migrations waiting, all reviewed`;
  });
  await check('API database role and clock', ['PROD_RUNTIME_DATABASE_URL'], async () => {
    need(found.database, 'Not checked: the migration history could not be read.');
    await checkRuntime(context, found.database);
    return 'Limited role and Morocco time as reviewed';
  });
  await check('Email settings', vercelSecrets, async () => {
    await checkSettings(context, { api: mailVariables });
    return 'All names exist. Only a real message proves delivery';
  });
  await check('Test gym', ['PROD_SUPABASE_PUBLISHABLE_KEY', 'PROD_SMOKE_OWNER_EMAIL', 'PROD_SMOKE_OWNER_PASSWORD', 'PROD_SMOKE_STAFF_EMAIL', 'PROD_SMOKE_STAFF_PASSWORD'], async () => {
    await checkTestGym(context);
    return 'Both accounts sign in and have the right access';
  });
  await check('Alerts and backup store', ['OPS_REPOSITORY', 'OPS_TOKEN', 'BACKUP_PUBLIC_KEY'], async () => {
    await checkPrivateStore(context);
    return 'Private, readable, and the backup key is valid';
  });
  return { ready: rows.every(({ passed }) => passed), rows };
}

export function formatReadiness({ ready, rows }) {
  return [
    `### Production readiness: ${ready ? 'ready' : 'NOT ready'}`, '', '| Check | Result | Detail |', '|---|---|---|',
    ...rows.map(({ name, passed, detail }) => `| ${name} | ${passed ? 'OK' : 'FAILED'} | ${detail.replaceAll('|', '\\|')} |`), '',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const readiness = await readReadiness();
  console.log(formatReadiness(readiness));
  process.exitCode = readiness.ready ? 0 : 1;
}
