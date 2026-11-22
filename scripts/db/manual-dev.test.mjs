import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

import { receiptFile, verifyCatalogAtBoundary } from './apply-cutover-prefix.mjs';
import {
  assertDevAutomationAllowed,
  loadDevMigrationEnv,
  parseDevArgs,
  printDevPlan,
  runDevMigration,
} from './manual-dev.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const projectRef = 'hlycqcypnlycidpgkkyb';
const syntheticUrl = `postgresql://postgres.${projectRef}:synthetic-plan-secret@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`;
const versions = registeredMigrationVersions();
const latest = versions.at(-1);
const expandVersion = '20261019170000';
const cutoverVersion = '20261019180000';
const manifest = JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));
const filenameFor = (version) => Object.keys(manifest).find((name) => name.startsWith(version));

function fakeSql(history, closed = []) {
  return {
    begin: async (mode, apply) => {
      assert.equal(mode, 'read only');
      return apply(async (strings) => {
        assert.match(strings[0], /supabase_migrations\.schema_migrations/);
        return history.map((version) => ({ version }));
      });
    },
    end: async () => { closed.push(true); },
  };
}

function deps({ history = [], env = { MIGRATION_DATABASE_URL: syntheticUrl }, interactive = false, overrides = {} } = {}) {
  const logs = [];
  const closed = [];
  return {
    logs,
    closed,
    base: {
      env,
      interactive,
      verifyTarget: (target, options) => {
        assert.equal(target, 'dev');
        assert.equal(options.targetEnv, 'dev');
        return projectRef;
      },
      verifyMigrations: () => {},
      openSql: () => fakeSql(history, closed),
      log: (...parts) => logs.push(parts.join(' ')),
      ...overrides,
    },
  };
}

test('argument parsing accepts plan, yes and a registered boundary only', () => {
  assert.deepEqual(parseDevArgs([]), { plan: false, yes: false, throughVersion: undefined, boundary: latest });
  assert.deepEqual(parseDevArgs(['--plan', '--yes', '--through', cutoverVersion]), {
    plan: true, yes: true, throughVersion: cutoverVersion, boundary: cutoverVersion,
  });
  for (const args of [['--unknown'], ['--through'], ['--through', 'not-a-version'], ['--through', '99991231235959']]) {
    assert.throws(() => parseDevArgs(args));
  }
});

test('automation and debug tracing are refused before any migration command', () => {
  assertDevAutomationAllowed({ MIGRATION_DATABASE_URL: syntheticUrl });
  for (const key of ['CI', 'CIRCLECI', 'GITLAB_CI', 'CI_JOB_NAME', 'CI_PIPELINE_SOURCE']) {
    assert.throws(() => assertDevAutomationAllowed({ [key]: 'true' }), /refuse CI/);
  }
  for (const key of ['CI_DEBUG_TRACE', 'CI_DEBUG_SERVICES']) {
    assert.throws(() => assertDevAutomationAllowed({ [key]: 'true' }), /Debug tracing/);
  }
});

test('.env.dev loading extracts only MIGRATION_DATABASE_URL without mutating env or reading other secrets', () => {
  const directory = mkdtempSync(join(tmpdir(), 'gymtrack-envdev-'));
  try {
    writeFileSync(join(directory, '.env.dev'), [
      '# approved migration credential',
      `MIGRATION_DATABASE_URL="${syntheticUrl}" # inline comment`,
      'DATABASE_URL=postgresql://runtime-secret@db.invalid/postgres',
      'SUPABASE_SERVICE_ROLE_KEY=service-secret',
      'OTHER_SECRET=do-not-copy',
      '',
    ].join('\n'));
    const env = { PATH: '/usr/bin' };
    const loaded = loadDevMigrationEnv({ env, cwd: directory });
    assert.equal(loaded.MIGRATION_DATABASE_URL, syntheticUrl);
    assert.equal(Object.hasOwn(loaded, 'DATABASE_URL'), false);
    assert.equal(Object.hasOwn(loaded, 'SUPABASE_SERVICE_ROLE_KEY'), false);
    assert.equal(Object.hasOwn(loaded, 'OTHER_SECRET'), false);
    assert.deepEqual(env, { PATH: '/usr/bin' });

    const existing = { MIGRATION_DATABASE_URL: 'postgresql://already-set' };
    assert.equal(
      loadDevMigrationEnv({ env: existing, cwd: directory, read: () => { throw new Error('must not read .env.dev'); } }),
      existing,
    );
    assert.equal(loadDevMigrationEnv({ env: {}, cwd: directory, exists: () => false }).MIGRATION_DATABASE_URL, undefined);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
});

test('plan mode reads history read-only and prints an empty verified summary without applying', async () => {
  const { logs, closed, base } = deps({ history: versions, overrides: {
    execute: () => { throw new Error('plan mode must not execute'); },
    confirm: () => { throw new Error('plan mode must not confirm'); },
  } });
  const result = await runDevMigration(['--plan'], base);
  const output = logs.join('\n');
  assert.equal(closed.length, 1);
  assert.equal(result.mode, 'plan');
  assert.deepEqual(result.pendingFiles, []);
  assert.match(output, new RegExp(`Verified DEV target: ${projectRef}`));
  assert.match(output, new RegExp(`Current live DB head: ${latest}`));
  assert.match(output, new RegExp(`Target boundary version: ${latest}`));
  assert.match(output, /0 pending migrations/);
  assert.match(output, /Staged cutover \/ writer lock required: no/);
  assert.ok(!output.includes('synthetic-plan-secret'));
  assert.ok(!output.includes(syntheticUrl));
});

test('plan mode lists exact pending filenames and flags a staged writer-lock boundary', async () => {
  const history = versions.slice(0, versions.indexOf(expandVersion));
  const { logs, base } = deps({ history, overrides: {
    execute: () => { throw new Error('plan mode must not execute'); },
  } });
  const result = await runDevMigration(['--plan', '--through', cutoverVersion], base);
  const output = logs.join('\n');
  assert.match(output, new RegExp(`Current live DB head: ${history.at(-1)}`));
  assert.match(output, new RegExp(`Target boundary version: ${cutoverVersion}`));
  assert.match(output, new RegExp(`2 pending migrations:\\n  ${filenameFor(expandVersion)}\\n  ${filenameFor(cutoverVersion)}`));
  assert.match(output, new RegExp(`Staged cutover / writer lock required: yes \\(${cutoverVersion}\\)`));
  assert.deepEqual(result.pendingFiles, [filenameFor(expandVersion), filenameFor(cutoverVersion)]);
  assert.deepEqual(result.stagedVersions, [cutoverVersion]);
  assert.ok(!output.includes('synthetic-plan-secret'));
});

test('non-TTY --yes proceeds outside CI but CI, debug tracing and missing --yes are blocked', async () => {
  const execute = async () => {};
  const { base, env } = deps({ history: versions.slice(0, -1), overrides: { execute } });
  const result = await runDevMigration(['--yes'], base);
  assert.equal(result.mode, 'apply');

  await assert.rejects(
    runDevMigration(['--yes'], { ...base, env: { ...env, CI: 'true' }, confirm: () => { throw new Error('must not confirm'); } }),
    /refuse CI/,
  );
  await assert.rejects(
    runDevMigration(['--yes'], { ...base, env: { ...env, CI_DEBUG_SERVICES: 'true' } }),
    /Debug tracing/,
  );
  await assert.rejects(
    runDevMigration([], base),
    /interactive terminal is required unless --yes/,
  );
});

test('implicit DEV apply refuses pending writer-locked cutover migrations until explicit --through is passed', async () => {
  const preCutoverHistory = versions.slice(0, versions.indexOf(cutoverVersion));
  let executed = 0;
  const { base } = deps({ history: preCutoverHistory, overrides: { execute: async () => { executed += 1; } } });
  await assert.rejects(
    runDevMigration(['--yes'], base),
    /explicit staged boundary \(--through <version>\)/,
  );
  assert.equal(executed, 0);

  const explicit = await runDevMigration(['--yes', '--through', cutoverVersion], base);
  assert.equal(explicit.mode, 'apply');
  assert.equal(explicit.boundary, cutoverVersion);
  assert.equal(executed, 1);
});

test('apply routes through the injected executor and prints the verified boundary and receipt path', async () => {
  const history = versions.slice(0, -1);
  const calls = [];
  const { logs, base } = deps({ history, overrides: {
    confirm: () => { throw new Error('--yes must skip confirmation'); },
    execute: async (options) => {
      calls.push(options);
      assert.equal(options.environment, 'dev');
      assert.equal(options.creatorContract, 'dev');
      assert.equal(options.throughVersion, latest);
      assert.equal(options.receipt, receiptFile);
      assert.equal(typeof options.openSql, 'function');
    },
  } });
  const result = await runDevMigration(['--yes'], base);
  assert.equal(calls.length, 1);
  assert.equal(result.mode, 'apply');
  assert.equal(result.boundary, latest);
  assert.equal(result.receipt, receiptFile);
  assert.ok(result.stagedVersions.length === 0);
  const output = logs.join('\n');
  assert.match(output, new RegExp(`DEV migration boundary verified: ${latest}`));
  assert.match(output, new RegExp(`Receipt: ${receiptFile.replaceAll('.', '\\.')}`));
  assert.ok(!output.includes('synthetic-plan-secret'));
  assert.ok(!output.includes(syntheticUrl));
});

test('early DEV boundaries use catalog-only verification and later boundaries keep receipt verification', async () => {
  const earlyBoundary = '20261019160000';
  const earlyCalls = [];
  const { base: earlyBase } = deps({
    history: versions.slice(0, versions.indexOf(earlyBoundary)),
    overrides: { execute: async (options) => { earlyCalls.push(options); } },
  });
  const early = await runDevMigration(['--yes', '--through', earlyBoundary], earlyBase);
  assert.equal(early.boundary, earlyBoundary);
  assert.equal(earlyCalls.length, 1);
  assert.equal(earlyCalls[0].verifyBoundary, verifyCatalogAtBoundary);

  const laterCalls = [];
  const { base: laterBase } = deps({
    history: versions.slice(0, versions.indexOf(expandVersion)),
    overrides: { execute: async (options) => { laterCalls.push(options); } },
  });
  await runDevMigration(['--yes', '--through', expandVersion], laterBase);
  assert.equal(laterCalls.length, 1);
  assert.equal(Object.hasOwn(laterCalls[0], 'verifyBoundary'), false);
});

test('printDevPlan is pure over its inputs and reports the boundary head as empty', () => {
  const logs = [];
  const result = printDevPlan({
    manifest,
    appliedHistory: [],
    throughVersion: versions[0],
    projectRef,
    log: (...parts) => logs.push(parts.join(' ')),
  });
  assert.equal(result.head, 'empty');
  assert.equal(result.projectRef, projectRef);
  assert.deepEqual(result.pendingFiles, [filenameFor(versions[0])]);
  assert.match(logs.join('\n'), /Current live DB head: empty/);
});
