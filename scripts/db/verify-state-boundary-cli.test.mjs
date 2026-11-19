/**
 * CLI boundary validation for `verify-state.mjs`.
 *
 * Invalid explicit boundaries must fail before any database client or session is
 * created. The postgres client is stubbed with a CJS preload sentinel so a DB
 * load attempt exits 99; boundary validation failures must exit non-zero without
 * that sentinel. Valid target configuration is provided so failures are not just
 * target-guard rejections.
 *
 * Discriminates the old bug where unknown boundaries slipped past the inline
 * check and explicit empty boundaries were treated as omitted.
 */
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./verify-state.mjs', import.meta.url));
const validTargetEnv = {
  ...process.env,
  GYMTRACK_TARGET_ENV: 'dev',
  MIGRATION_DATABASE_URL:
    'postgresql://postgres.hlycqcypnlycidpgkkyb:fixture-password@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require',
};
delete validTargetEnv.DATABASE_URL;

const sentinelMessage = 'SENTINEL_POSTGRES_CLIENT_LOAD';
const sentinelExit = 99;

function withPostgresSentinel(fn) {
  const dir = mkdtempSync(join(tmpdir(), 'verify-boundary-cli-'));
  const preload = join(dir, 'postgres-sentinel.cjs');
  writeFileSync(
    preload,
    [
      "const Module = require('node:module');",
      'const orig = Module._load;',
      'Module._load = function(request, parent, isMain) {',
      "  if (request === 'postgres') {",
      `    process.stderr.write(${JSON.stringify(`${sentinelMessage}\\n`)});`,
      `    process.exit(${sentinelExit});`,
      '  }',
      '  return orig.call(this, request, parent, isMain);',
      '};',
      '',
    ].join('\n'),
  );
  try {
    return fn(preload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

function runCli(preload, boundaryArg) {
  const args = ['--require', preload, script, 'before'];
  if (boundaryArg !== undefined) args.push(boundaryArg);
  return spawnSync(process.execPath, args, {
    cwd: fileURLToPath(new URL('../..', import.meta.url)),
    env: validTargetEnv,
    encoding: 'utf8',
    timeout: 15_000,
  });
}

function assertRejectedBeforeDb(result, label) {
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.notEqual(
    result.status,
    sentinelExit,
    `${label}: postgres client/session was created before boundary validation`,
  );
  assert.equal(
    output.includes(sentinelMessage),
    false,
    `${label}: postgres sentinel fired before boundary validation`,
  );
  assert.equal(result.status, 1, `${label}: expected validation failure exit 1`);
  assert.equal(result.signal, null, `${label}: process must not terminate from a signal`);
  assert.equal(result.error, undefined, `${label}: process error ${result.error?.message ?? ''}`);
}

function assertReachedDb(result, label) {
  const output = `${result.stdout ?? ''}${result.stderr ?? ''}`;
  assert.equal(result.error, undefined, `${label}: process error ${result.error?.message ?? ''}`);
  assert.equal(
    result.status,
    sentinelExit,
    `${label}: expected boundary to pass and reach DB sentinel, got status ${result.status}\n${output}`,
  );
  assert.match(output, new RegExp(sentinelMessage), `${label}: missing postgres sentinel`);
}

test('control: omitted boundary passes validation and reaches database client stub', () => {
  withPostgresSentinel(preload => {
    assertReachedDb(runCli(preload), 'omitted boundary');
  });
});

test('control: valid known boundary passes validation and reaches database client stub', () => {
  withPostgresSentinel(preload => {
    assertReachedDb(runCli(preload, '20260928225500'), 'valid boundary');
  });
});

test('unknown boundary exits non-zero before database client/session creation', () => {
  withPostgresSentinel(preload => {
    assertRejectedBeforeDb(runCli(preload, '99991231235959'), 'unknown boundary');
  });
});

test('explicit empty boundary exits non-zero before database client/session creation', () => {
  withPostgresSentinel(preload => {
    assertRejectedBeforeDb(runCli(preload, ''), 'explicit empty boundary');
  });
});

test('malformed boundaries exit non-zero before database client/session creation', () => {
  for (const boundary of ['not-a-version', '2026-10-19', '2026101918000', '202610191800000', '../escape']) {
    withPostgresSentinel(preload => {
      assertRejectedBeforeDb(runCli(preload, boundary), `malformed boundary ${JSON.stringify(boundary)}`);
    });
  }
});
