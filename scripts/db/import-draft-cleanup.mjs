import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

import { describeError } from './redact.mjs';

export const CLEANUP_JOB_NAME = 'gymtrack-import-draft-cleanup';
export const CLEANUP_JOB_SCHEDULE = '0 * * * *';
export const CLEANUP_JOB_COMMAND = 'SELECT private.purge_expired_member_import_drafts()';
const USAGE = 'Usage: node --env-file=<env file> scripts/db/import-draft-cleanup.mjs --check | --apply <Supabase project ref>';
const MISSING_FUNCTION = 'The purge function private.purge_expired_member_import_drafts() is missing. Apply migration 20261229020000_member_import_drafts before scheduling cleanup.';
const PROJECT_REF = /^[a-z0-9][a-z0-9-]{1,62}$/;

function readConnectionUrl(env) {
  const value = env.MIGRATION_DATABASE_URL;
  if (!value) throw new Error('MIGRATION_DATABASE_URL is required');
  let connection;
  try {
    connection = new URL(value);
  } catch {
    throw new Error('MIGRATION_DATABASE_URL is not a valid connection URL');
  }
  if (!['postgres:', 'postgresql:'].includes(connection.protocol)) {
    throw new Error('MIGRATION_DATABASE_URL must be a PostgreSQL connection URL');
  }
  return connection;
}

function assertProjectRef(projectRef) {
  const normalized = typeof projectRef === 'string' ? projectRef.toLowerCase() : '';
  if (!PROJECT_REF.test(normalized)) throw new Error('A valid Supabase project ref is required for --apply');
  return normalized;
}

export function assertConnectionMatchesProjectRef(connectionUrl, projectRef) {
  const connection = readConnectionUrl({ MIGRATION_DATABASE_URL: connectionUrl });
  const ref = assertProjectRef(projectRef);
  let username;
  try {
    username = decodeURIComponent(connection.username);
  } catch {
    username = connection.username;
  }
  const host = connection.hostname.toLowerCase();
  const connectionBelongsToRef = username === `postgres.${ref}`
    || host === `${ref}.supabase.co`
    || host === `db.${ref}.supabase.co`;
  if (!connectionBelongsToRef) {
    throw new Error(`The MIGRATION_DATABASE_URL connection does not belong to Supabase project ${ref}`);
  }
  return ref;
}

function openMigrationSql(url) {
  const require = createRequire(new URL('../../apps/api/package.json', import.meta.url));
  return (require('postgres').default ?? require('postgres'))(url, {
    ssl: 'require', prepare: false, max: 1, connect_timeout: 15, idle_timeout: 0, onnotice: () => {},
  });
}

async function readState(sql) {
  const [fn] = await sql.unsafe(
    "SELECT pg_catalog.to_regprocedure('private.purge_expired_member_import_drafts()') IS NOT NULL AS present",
  );
  if (!fn?.present) throw new Error(MISSING_FUNCTION);
  const [extension] = await sql.unsafe(
    "SELECT EXISTS (SELECT 1 FROM pg_catalog.pg_extension WHERE extname = 'pg_cron') AS present",
  );
  if (!extension?.present) return { extension: false, jobs: [], database: null, lastRunStatus: 'not scheduled' };
  const [database] = await sql.unsafe('SELECT pg_catalog.current_database() AS name');
  const jobs = await sql.unsafe(
    'SELECT jobid::text AS jobid, jobname, schedule, command, database, active FROM cron.job WHERE jobname = $1 ORDER BY jobid',
    [CLEANUP_JOB_NAME],
  );
  let lastRunStatus = 'never';
  if (jobs.length === 1) {
    const runs = await sql.unsafe(
      'SELECT status FROM cron.job_run_details WHERE jobid = $1::bigint ORDER BY start_time DESC, runid DESC LIMIT 1',
      [jobs[0].jobid],
    );
    lastRunStatus = typeof runs[0]?.status === 'string' ? runs[0].status : 'never';
  }
  return { extension: true, jobs, database: database?.name ?? null, lastRunStatus };
}

function isDesiredJob(job, database) {
  return job.schedule === CLEANUP_JOB_SCHEDULE
    && job.command === CLEANUP_JOB_COMMAND
    && job.database === database
    && job.active === true;
}

function describeJob(state, projectRef) {
  const job = state.jobs[0];
  return `${projectRef}: ${CLEANUP_JOB_NAME} schedule="${job.schedule}" lastRun=${state.lastRunStatus}`;
}

export async function manageImportDraftCleanup({ args, env = process.env, openSql = openMigrationSql } = {}) {
  const [mode, targetRef, ...rest] = args ?? [];
  if (rest.length > 0 || (mode !== '--check' && mode !== '--apply') || (mode === '--check') !== (targetRef === undefined)) {
    throw new Error(USAGE);
  }
  const connection = readConnectionUrl(env);
  const projectRef = mode === '--apply' ? assertConnectionMatchesProjectRef(connection.href, targetRef) : null;
  const sql = openSql(env.MIGRATION_DATABASE_URL);
  try {
    const initial = await readState(sql);
    if (mode === '--check') {
      if (!initial.extension) throw new Error(`${CLEANUP_JOB_NAME} is missing: pg_cron is not installed`);
      if (initial.jobs.length !== 1 || !isDesiredJob(initial.jobs[0], initial.database)) {
        throw new Error(`${CLEANUP_JOB_NAME} is missing or misconfigured`);
      }
      return `${describeJob(initial, targetRef ?? 'current')} is ready`;
    }
    let action = 'unchanged';
    if (!initial.extension) {
      await sql.unsafe('CREATE EXTENSION IF NOT EXISTS pg_cron');
      action = 'created';
    }
    let current = await readState(sql);
    if (!current.extension) throw new Error('pg_cron could not be installed');
    if (current.jobs.length !== 1 || !isDesiredJob(current.jobs[0], current.database)) {
      for (const job of current.jobs) {
        await sql.unsafe('SELECT cron.unschedule($1::bigint)', [job.jobid]);
      }
      await sql.unsafe('SELECT cron.schedule($1, $2, $3)', [CLEANUP_JOB_NAME, CLEANUP_JOB_SCHEDULE, CLEANUP_JOB_COMMAND]);
      if (current.jobs.length > 0) action = 'updated';
      else if (action === 'unchanged') action = 'created';
      current = await readState(sql);
    }
    if (current.jobs.length !== 1 || !isDesiredJob(current.jobs[0], current.database)) {
      throw new Error(`${CLEANUP_JOB_NAME} did not reconcile to one hourly job`);
    }
    return `${describeJob(current, projectRef)} (${action})`;
  } finally {
    await sql.end?.({ timeout: 5 });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await manageImportDraftCleanup({ args: process.argv.slice(2), env: process.env }));
  } catch (error) {
    console.error(describeError(error, process.env));
    process.exitCode = 1;
  }
}
