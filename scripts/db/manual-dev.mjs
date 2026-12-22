import { existsSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import { createInterface } from 'node:readline/promises';
import { pathToFileURL } from 'node:url';
import { parseEnv } from 'node:util';

import {
  applyCutoverPrefix,
  readAppliedHistory,
  receiptFile,
  receiptInvariantVersion,
  verifyCatalogAtBoundary,
} from './apply-cutover-prefix.mjs';
import { verifyMigrationTarget } from './assert-target.mjs';
import { buildMigrationPlan, CUTOVER_WRITER_LOCK_VERSIONS } from './cutover-plan.mjs';
import { describeSafeMetadata, redactSecrets } from './redact.mjs';
import { registeredMigrationVersions, verifyLocalMigrations } from './verify-state.mjs';

const usage = 'Usage: db:apply:dev [--plan] [--yes] [--through <version>]';
const migrationEnvKey = 'MIGRATION_DATABASE_URL';
const ciKeys = ['CI', 'CIRCLECI', 'GITLAB_CI', 'CI_JOB_NAME', 'CI_PIPELINE_SOURCE'];
const debugKeys = ['CI_DEBUG_TRACE', 'CI_DEBUG_SERVICES'];

function stop(message) {
  throw Object.assign(new Error(message), { operatorMessage: message });
}

export function parseDevArgs(args) {
  let plan = false;
  let yes = false;
  let throughVersion;
  for (let index = 0; index < args.length; index += 1) {
    const argument = args[index];
    if (argument === '--plan') plan = true;
    else if (argument === '--yes') yes = true;
    else if (argument === '--through') {
      throughVersion = args[++index];
      if (!/^\d{14}$/.test(throughVersion ?? '')) stop(usage);
    } else stop(usage);
  }
  const registered = registeredMigrationVersions();
  const boundary = throughVersion ?? registered.at(-1);
  if (!registered.includes(boundary)) stop('Use a registered migration boundary.');
  return { plan, yes, throughVersion, boundary };
}

export function loadDevMigrationEnv({
  env = process.env,
  cwd = process.cwd(),
  exists = existsSync,
  read = readFileSync,
} = {}) {
  if (typeof env[migrationEnvKey] === 'string' && env[migrationEnvKey]) return env;
  const path = resolve(cwd, '.env.dev');
  if (!exists(path)) return env;
  const parsed = parseEnv(read(path, 'utf8'));
  if (typeof parsed[migrationEnvKey] === 'string' && parsed[migrationEnvKey]) {
    return { ...env, [migrationEnvKey]: parsed[migrationEnvKey] };
  }
  return env;
}

export function assertDevAutomationAllowed(env = process.env) {
  if (ciKeys.some((key) => env[key])) stop('DEV migrations are for local use only and refuse CI.');
  if (debugKeys.some((key) => env[key] && env[key] !== 'false' && env[key] !== '0')) {
    stop('Debug tracing is forbidden.');
  }
}

export function readDevManifest(cwd = process.cwd()) {
  return JSON.parse(readFileSync(resolve(cwd, 'supabase/migrations/manifest.json'), 'utf8'));
}

export async function readDevAppliedHistory(sql) {
  return sql.begin('read only', (tx) => readAppliedHistory(tx));
}

export function openDevSql(migrationDatabaseUrl) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  return (require('postgres').default ?? require('postgres'))(migrationDatabaseUrl, {
    ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
  });
}

export function printDevPlan({
  manifest,
  appliedHistory,
  throughVersion,
  projectRef,
  log = console.log,
} = {}) {
  const plan = buildMigrationPlan({ manifest, appliedHistory, throughVersion });
  const head = appliedHistory.at(-1) ?? 'empty';
  const pendingFiles = plan.pending.map((entry) => entry.name);
  const stagedVersions = plan.pending
    .map((entry) => entry.version)
    .filter((version) => CUTOVER_WRITER_LOCK_VERSIONS.includes(version));

  log(`Verified DEV target: ${projectRef}`);
  log(`Current live DB head: ${head}`);
  log(`Target boundary version: ${plan.boundary}`);
  if (pendingFiles.length === 0) log('0 pending migrations');
  else {
    log(`${pendingFiles.length} pending migration${pendingFiles.length === 1 ? '' : 's'}:`);
    for (const name of pendingFiles) log(`  ${name}`);
  }
  log(`Staged cutover / writer lock required: ${stagedVersions.length ? `yes (${stagedVersions.join(', ')})` : 'no'}`);

  return { ...plan, projectRef, head, pendingFiles, stagedVersions };
}

async function confirmDevApply({ interactive, boundary }) {
  if (!interactive) stop('An interactive terminal is required unless --yes is passed.');
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  let answer;
  try {
    answer = await prompt.question(`Type APPLY DEV to apply up to ${boundary}: `);
  } finally {
    prompt.close();
  }
  if (answer !== 'APPLY DEV') stop('Migration cancelled.');
}

export async function runDevMigration(args, {
  env = process.env,
  cwd = process.cwd(),
  interactive = process.stdin.isTTY && process.stdout.isTTY,
  confirm = confirmDevApply,
  verifyTarget = verifyMigrationTarget,
  verifyMigrations = verifyLocalMigrations,
  openSql = openDevSql,
  readHistory = readDevAppliedHistory,
  readManifest = readDevManifest,
  plan = printDevPlan,
  execute = applyCutoverPrefix,
  log = console.log,
} = {}) {
  const options = parseDevArgs(args);
  const migrationEnv = loadDevMigrationEnv({ env, cwd });
  assertDevAutomationAllowed(migrationEnv);

  let projectRef;
  try {
    projectRef = verifyTarget('dev', {
      targetEnv: 'dev',
      migrationDatabaseUrl: migrationEnv[migrationEnvKey],
    });
  } catch (error) {
    stop(error.message);
  }
  verifyMigrations();

  const manifest = readManifest(cwd);
  const planSql = openSql(migrationEnv[migrationEnvKey]);
  let summary;
  try {
    const appliedHistory = await readHistory(planSql);
    summary = plan({ manifest, appliedHistory, throughVersion: options.boundary, projectRef, log });
  } finally {
    await planSql.end({ timeout: 5 });
  }

  if (options.plan) {
    return { ...summary, mode: 'plan' };
  }

  if (!options.throughVersion && summary.stagedVersions.length > 0) {
    stop(`Pending migration ${summary.stagedVersions.join(', ')} requires an explicit staged boundary (--through <version>) after retiring and draining legacy writers.`);
  }

  if (!options.yes) await confirm({ interactive, boundary: options.boundary });
  await execute({
    environment: 'dev',
    creatorContract: 'dev',
    throughVersion: options.boundary,
    cwd,
    receipt: receiptFile,
    ...(options.boundary < receiptInvariantVersion && { verifyBoundary: verifyCatalogAtBoundary }),
    openSql: () => openSql(migrationEnv[migrationEnvKey]),
  });
  log(`DEV migration boundary verified: ${summary.boundary}`);
  log(`Receipt: ${receiptFile}`);
  return { ...summary, mode: 'apply', receipt: receiptFile };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    await runDevMigration(process.argv.slice(2));
  } catch (error) {
    const safeEnv = loadDevMigrationEnv();
    if (error?.operatorMessage) {
      const message = redactSecrets(error.operatorMessage, safeEnv);
      const metadata = describeSafeMetadata(error.cause, safeEnv);
      console.error(metadata ? `${message} (${metadata})` : message);
    } else {
      const metadata = describeSafeMetadata(error, safeEnv);
      console.error(metadata
        ? `DEV migration stopped or the outcome is uncertain (${metadata}). Inspect live history and catalog before retrying; credential details suppressed.`
        : 'DEV migration stopped or the outcome is uncertain. Inspect live history and catalog before retrying; credential details suppressed.');
    }
    process.exitCode = 1;
  }
}
