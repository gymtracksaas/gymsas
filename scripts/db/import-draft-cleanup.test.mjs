import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import test from 'node:test';

import {
  CLEANUP_JOB_COMMAND,
  CLEANUP_JOB_NAME,
  CLEANUP_JOB_SCHEDULE,
  manageImportDraftCleanup,
} from './import-draft-cleanup.mjs';

const projectRef = 'hlycqcypnlycidpgkkyb';
const secret = 'synthetic-cleanup-secret';
const env = {
  MIGRATION_DATABASE_URL: `postgresql://postgres.${projectRef}:${secret}@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`,
};

function fakeClient({
  functionPresent = true,
  extension = true,
  jobs = [],
  lastRunStatus = null,
  failSchedule = false,
} = {}) {
  const calls = [];
  let hasExtension = extension;
  let nextJobId = 10;
  let currentJobs = jobs.map((job) => ({ active: true, database: 'postgres', command: CLEANUP_JOB_COMMAND, ...job }));
  const runs = new Map(lastRunStatus ? currentJobs.map((job) => [job.jobid, lastRunStatus]) : []);
  const sql = {
    async unsafe(query, params = []) {
      calls.push({ query, params });
      if (query.includes('to_regprocedure')) return [{ present: functionPresent }];
      if (query.includes('pg_extension')) return [{ present: hasExtension }];
      if (query === 'SELECT pg_catalog.current_database() AS name') return [{ name: 'postgres' }];
      if (query === 'CREATE EXTENSION IF NOT EXISTS pg_cron') {
        hasExtension = true;
        return [];
      }
      if (query.startsWith('SELECT jobid::text')) {
        return currentJobs
          .filter((job) => job.jobname === params[0])
          .sort((left, right) => left.jobid - right.jobid)
          .map((job) => ({ ...job, jobid: String(job.jobid) }));
      }
      if (query.startsWith('SELECT cron.unschedule')) {
        currentJobs = currentJobs.filter((job) => job.jobid !== Number(params[0]));
        return [{ unschedule: true }];
      }
      if (query.startsWith('SELECT cron.schedule')) {
        if (failSchedule) throw new Error('schedule failed');
        const [jobname, schedule, command] = params;
        const jobid = nextJobId++;
        currentJobs.push({ jobid, jobname, schedule, command, database: 'postgres', active: true });
        return [{ schedule: jobid }];
      }
      if (query.startsWith('SELECT status FROM cron.job_run_details')) {
        const status = runs.get(Number(params[0])) ?? (currentJobs.length === 1 ? lastRunStatus : null);
        return status ? [{ status }] : [];
      }
      throw new Error(`Unexpected query: ${query}`);
    },
    async end() {},
  };
  return { sql, calls, jobs: () => currentJobs };
}

test('apply refuses a connection that belongs to another project ref without connecting', async () => {
  let opened = 0;
  await assert.rejects(
    manageImportDraftCleanup({
      args: ['--apply', 'jxjdgoleefgdqlfpjsji'],
      env,
      openSql: () => { opened += 1; return fakeClient().sql; },
    }),
    /does not belong to Supabase project/,
  );
  assert.equal(opened, 0);
  const directHost = fakeClient();
  await assert.rejects(
    manageImportDraftCleanup({
      args: ['--apply', 'jxjdgoleefgdqlfpjsji'],
      env: { MIGRATION_DATABASE_URL: `postgresql://postgres:${secret}@db.${projectRef}.supabase.co:5432/postgres` },
      openSql: () => directHost.sql,
    }),
    /does not belong to Supabase project/,
  );
  assert.deepEqual(directHost.calls, []);
  await assert.rejects(
    manageImportDraftCleanup({ args: ['--apply'], env, openSql: () => { opened += 1; } }),
    /Usage:/,
  );
  assert.equal(opened, 0);
});

test('check only reports and never writes, including when misconfigured', async () => {
  const ready = fakeClient({
    jobs: [{ jobid: 4, jobname: CLEANUP_JOB_NAME, schedule: CLEANUP_JOB_SCHEDULE, command: CLEANUP_JOB_COMMAND, database: 'postgres' }],
    lastRunStatus: 'succeeded',
  });
  const report = await manageImportDraftCleanup({ args: ['--check'], env, openSql: () => ready.sql });
  assert.match(report, new RegExp(`${CLEANUP_JOB_NAME} schedule="${CLEANUP_JOB_SCHEDULE.replaceAll('*', '\\*')}" lastRun=succeeded`));
  assert.equal(ready.calls.some(({ query }) => /^(CREATE|SELECT cron\.(?:un)?schedule)/.test(query)), false);

  for (const [options, reason] of [
    [{ extension: false }, /pg_cron is not installed/],
    [{ jobs: [] }, /missing or misconfigured/],
    [{ jobs: [{ jobid: 4, jobname: CLEANUP_JOB_NAME, schedule: '0 0 * * *', command: CLEANUP_JOB_COMMAND, database: 'postgres' }] }, /missing or misconfigured/],
  ]) {
    const client = fakeClient(options);
    await assert.rejects(manageImportDraftCleanup({ args: ['--check'], env, openSql: () => client.sql }), reason);
    assert.equal(client.calls.some(({ query }) => /^(CREATE|SELECT cron\.(?:un)?schedule)/.test(query)), false);
  }
});

test('apply creates pg_cron and one hourly purge job, and a second apply keeps one job unchanged', async () => {
  const first = fakeClient({ extension: false });
  const created = await manageImportDraftCleanup({ args: ['--apply', projectRef], env, openSql: () => first.sql });
  assert.match(created, /\(created\)/);
  assert.equal(first.jobs().length, 1);
  assert.deepEqual(first.jobs()[0], {
    jobid: 10,
    jobname: CLEANUP_JOB_NAME,
    schedule: CLEANUP_JOB_SCHEDULE,
    command: CLEANUP_JOB_COMMAND,
    database: 'postgres',
    active: true,
  });
  assert.equal(first.calls.some(({ query }) => query === 'CREATE EXTENSION IF NOT EXISTS pg_cron'), true);

  const existing = fakeClient({ jobs: first.jobs(), lastRunStatus: 'succeeded' });
  const second = await manageImportDraftCleanup({ args: ['--apply', projectRef], env, openSql: () => existing.sql });
  assert.match(second, /\(unchanged\)/);
  assert.match(second, /lastRun=succeeded/);
  assert.equal(existing.jobs().length, 1);
  assert.equal(existing.calls.some(({ query }) => /^SELECT cron\.(?:un)?schedule/.test(query)), false);
  assert.equal(existing.calls.some(({ query }) => query === 'CREATE EXTENSION IF NOT EXISTS pg_cron'), false);
});

test('apply corrects a misconfigured or duplicate job to exactly one job', async () => {
  for (const jobs of [
    [{ jobid: 3, jobname: CLEANUP_JOB_NAME, schedule: '*/5 * * * *', command: CLEANUP_JOB_COMMAND, database: 'postgres' }],
    [
      { jobid: 3, jobname: CLEANUP_JOB_NAME, schedule: CLEANUP_JOB_SCHEDULE, command: CLEANUP_JOB_COMMAND, database: 'postgres' },
      { jobid: 4, jobname: CLEANUP_JOB_NAME, schedule: CLEANUP_JOB_SCHEDULE, command: CLEANUP_JOB_COMMAND, database: 'postgres' },
    ],
    [{ jobid: 3, jobname: CLEANUP_JOB_NAME, schedule: CLEANUP_JOB_SCHEDULE, command: 'SELECT 1', database: 'postgres' }],
  ]) {
    const client = fakeClient({ jobs });
    const report = await manageImportDraftCleanup({ args: ['--apply', projectRef], env, openSql: () => client.sql });
    assert.match(report, /\(updated\)/);
    assert.equal(client.jobs().length, 1);
    assert.equal(client.jobs()[0].jobname, CLEANUP_JOB_NAME);
    assert.equal(client.jobs()[0].schedule, CLEANUP_JOB_SCHEDULE);
    assert.equal(client.jobs()[0].command, CLEANUP_JOB_COMMAND);
  }
});

test('a missing purge function stops with a clear message before any write', async () => {
  const client = fakeClient({ extension: false, functionPresent: false });
  await assert.rejects(
    manageImportDraftCleanup({ args: ['--apply', projectRef], env, openSql: () => client.sql }),
    /purge function private\.purge_expired_member_import_drafts\(\) is missing.*20261229020000_member_import_drafts/,
  );
  assert.equal(client.calls.some(({ query }) => /^(CREATE|SELECT cron\.(?:un)?schedule)/.test(query)), false);
});

test('the CLI reports a refused target without printing the connection or password', () => {
  const run = spawnSync(process.execPath, ['scripts/db/import-draft-cleanup.mjs', '--apply', 'jxjdgoleefgdqlfpjsji'], {
    encoding: 'utf8',
    env: { ...process.env, MIGRATION_DATABASE_URL: env.MIGRATION_DATABASE_URL },
  });
  assert.equal(run.status, 1);
  assert.match(run.stderr, /does not belong to Supabase project/);
  for (const output of [run.stdout, run.stderr]) {
    assert.equal(output.includes(secret), false);
    assert.equal(output.includes(env.MIGRATION_DATABASE_URL), false);
    assert.equal(output.includes('aws-1-eu-west-1.pooler.supabase.com'), false);
  }
});
