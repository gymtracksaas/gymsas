import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { readAppliedHistory, verifyLivePreconditions } from '../db/apply-cutover-prefix.mjs';
import { verifyMigrationTarget } from '../db/assert-target.mjs';
import { buildMigrationPlan } from '../db/cutover-plan.mjs';
import { connectWithCa } from '../db/manual-prod.mjs';
import { redactSecrets } from '../db/redact.mjs';
import { unreviewedRisks } from '../db/reviewed-migrations.mjs';
import { registeredMigrationVersions } from '../db/verify-state.mjs';
import { checkPublicHealth, readProductionVariables, readVercelBaseline, resolveVercelDeployment, runCommand } from './prod-rollout.mjs';

const requiredVariables = {
  web: ['GYMTRACK_API_PROTECTION_BYPASS_SECRET', 'NEXT_PUBLIC_API_URL', 'NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY', 'NEXT_PUBLIC_SUPABASE_URL'],
  api: ['CORS_ALLOWED_ORIGINS', 'DATABASE_URL', 'MAIL_FROM', 'MAIL_LOGIN_URL', 'RBAC_CUSTOM_ROLE_ACTIONS', 'RESEND_API_KEY',
    'SUPABASE_PUBLISHABLE_KEY', 'SUPABASE_SECRET_KEY', 'SUPABASE_URL'],
};

const need = (condition, message) => {
  if (!condition) throw new Error(message);
};

async function checkVercel({ env, fetchImpl }) {
  const { webBaselineId, apiBaselineId } = await readVercelBaseline({ env, fetchImpl });
  const [web, api] = await Promise.all([webBaselineId, apiBaselineId].map((id) => resolveVercelDeployment({ id, env, fetchImpl })));
  need(web.revision && web.revision === api.revision, 'The live web and API come from different commits.');
}

async function checkSettings({ env, fetchImpl }) {
  const missing = [];
  for (const [app, names] of Object.entries(requiredVariables)) {
    const present = await readProductionVariables({ projectId: env[`VERCEL_${app.toUpperCase()}_PROJECT_ID`], env, fetchImpl });
    missing.push(...names.filter((name) => !present.includes(name)).map((name) => `${app} ${name}`));
  }
  need(missing.length === 0, `Missing in Vercel production: ${missing.join(', ')}.`);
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
    await checkVercel(context);
    return 'Automatic domains are off, no deploy hooks, live web and API match';
  });
  await check('Vercel settings', vercelSecrets, async () => {
    await checkSettings(context);
    return 'Every required variable name exists';
  });
  await check('Live app', [], async () => {
    await checkPublicHealth({ fetchImpl, attempts: 1 });
    return 'Login page, API and database answer';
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
