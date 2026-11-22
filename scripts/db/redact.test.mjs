import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

import { describeError, describeSafeMetadata, redactOutput, redactSecrets } from './redact.mjs';

const password = 'synthetic!pass';
const encodedPassword = 'synthetic%21pass';
const databaseUrl = `postgresql://postgres.hlycqcypnlycidpgkkyb:${password}@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`;
const env = { MIGRATION_DATABASE_URL: databaseUrl };
const root = fileURLToPath(new URL('../..', import.meta.url));
const verifyStateScript = fileURLToPath(new URL('./verify-state.mjs', import.meta.url));
const runCliScript = fileURLToPath(new URL('./run-cli.mjs', import.meta.url));

function cliEnv(overrides = {}) {
  const result = { ...process.env, GYMTRACK_TARGET_ENV: 'dev', MIGRATION_DATABASE_URL: databaseUrl, ...overrides };
  delete result.DATABASE_URL;
  return result;
}

function withPreload(source, fn) {
  const dir = mkdtempSync(join(tmpdir(), 'db-redact-'));
  const preload = join(dir, 'preload.cjs');
  writeFileSync(preload, source);
  try {
    return fn(preload);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('redacts connection strings, raw and encoded credentials, usernames and tokens', () => {
  const message = [
    `connect ${databaseUrl} failed`,
    'user postgres.hlycqcypnlycidpgkkyb',
    `tried ${password} and ${encodedPassword}`,
    'Authorization: Bearer abc.def.ghi',
    'jwt=eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
  ].join('; ');
  const safe = redactSecrets(message, env);
  assert.match(safe, /\[REDACTED_DATABASE_URL\]/);
  assert.match(safe, /Bearer \[REDACTED_TOKEN\]/);
  assert.match(safe, /\[REDACTED_TOKEN\]/);
  for (const secret of [password, encodedPassword, 'hlycqcypnlycidpgkkyb', 'abc.def.ghi', 'eyJhbGci', databaseUrl]) {
    assert.equal(safe.includes(secret), false, `${secret} leaked`);
  }
  assert.doesNotMatch(safe, /postgres(?:ql)?:\/\//);
});

test('redacts database URLs split by terminal color sequences', () => {
  const coloredUrl = [...databaseUrl].map(char => `\x1b[32m${char}\x1b[39m`).join('');
  assert.equal(redactSecrets(`connect ${coloredUrl} failed`, env), 'connect [REDACTED_DATABASE_URL] failed');
});

test('redacts key=value secret assignments while preserving schema identifiers', () => {
  const message = 'relation private.credential_gates failed on invitation_token_hash with password=raw_pw_99 and api_key: tok_123';
  const safe = redactSecrets(message, env);
  assert.match(safe, /private\.credential_gates/);
  assert.match(safe, /invitation_token_hash/);
  assert.match(safe, /password=\[REDACTED\]/);
  assert.match(safe, /api_key: \[REDACTED\]/);
  assert.equal(safe.includes('raw_pw_99'), false);
  assert.equal(safe.includes('tok_123'), false);
});

test('redactOutput keeps the existing CLI wrapper contract', () => {
  const safe = redactOutput(`failed ${encodedPassword} ${password} postgresql://other:secret@host/db`, databaseUrl);
  assert.doesNotMatch(safe, /synthetic/);
  assert.doesNotMatch(safe, /other:secret/);
});

test('describeError preserves assertion code and diff while redacting embedded credentials', () => {
  let credentialAssertion;
  try {
    assert.equal(`catalog ${databaseUrl}`, 'expected catalog', 'Missing private schema');
  } catch (error) {
    credentialAssertion = error;
  }
  const detailed = describeError(credentialAssertion, env);
  assert.match(detailed, /Missing private schema/);
  assert.match(detailed, /ERR_ASSERTION/);
  assert.doesNotMatch(detailed, /synthetic/);
  assert.doesNotMatch(detailed, /postgres(?:ql)?:\/\//);

  let diff;
  try {
    assert.deepEqual({ policy: 'missing', tables: ['organizations'] }, { policy: 'present', tables: ['organizations', 'sites'] });
  } catch (error) {
    diff = error;
  }
  const diffSummary = describeError(diff, env);
  assert.match(diffSummary, /policy/);
  assert.match(diffSummary, /ERR_ASSERTION/);
  assert.match(diffSummary, /actual|expected/);
});

test('describeError keeps structural PG fields but drops row values from detail and hint', () => {
  const email = 'member@example.com';
  const failure = Object.assign(new Error(`permission denied for organizations (${databaseUrl}) using ${password}`), {
    code: '42501',
    detail: `Key (email)=(${email}) already exists.`,
    hint: `Consider ${email}`,
    constraint: 'organizations_pkey',
    table: 'organizations',
    routine: 'RangeVarGetRelidExtended',
  });
  const detailed = describeError(failure, env);
  for (const expected of ['code=42501', 'constraint=organizations_pkey', 'table=organizations',
    'routine=RangeVarGetRelidExtended', '[REDACTED_DATABASE_URL]']) {
    assert.ok(detailed.includes(expected), `${expected} missing from ${detailed}`);
  }
  assert.equal(detailed.includes('detail='), false, `detail leaked: ${detailed}`);
  assert.equal(detailed.includes('hint='), false, `hint leaked: ${detailed}`);
  assert.equal(detailed.includes(email), false, `email leaked: ${detailed}`);
  assert.doesNotMatch(detailed, /synthetic/);
  assert.doesNotMatch(detailed, /postgres(?:ql)?:\/\//);
});

test('a 23505 duplicate-key error never leaks the email in its detail', () => {
  const email = 'member@example.com';
  const duplicate = Object.assign(new Error('duplicate key value violates unique constraint'), {
    code: '23505',
    detail: `Key (email)=(${email}) already exists.`,
    hint: 'Use a different email.',
    schema: 'app',
    table: 'members',
    constraint: 'members_email_key',
    routine: '_bt_check_unique',
  });
  const detailed = describeError(duplicate, env);
  const safe = describeSafeMetadata(duplicate, env);
  for (const [label, output] of [['describeError', detailed], ['describeSafeMetadata', safe]]) {
    assert.equal(output.includes(email), false, `${label} leaked the email: ${output}`);
    assert.match(output, /code=23505/);
    assert.match(output, /constraint=members_email_key/);
  }
  assert.match(safe, /schema=app/);
  assert.match(safe, /table=members/);
  assert.match(safe, /routine=_bt_check_unique/);
});

test('describeSafeMetadata allowlists structural PG/assertion fields and drops raw message, detail and hint', () => {
  const arbitrarySecret = 'opaque-synthetic-token-9f8e7d';
  const pgFailure = Object.assign(new Error(arbitrarySecret), {
    code: '23505',
    detail: `Key (slug)=(${arbitrarySecret}) already exists.`,
    hint: `Avoid ${arbitrarySecret}`,
    schema: 'app',
    table: 'organizations',
    constraint: 'organizations_slug_key',
    routine: '_bt_check_unique',
  });
  const meta = describeSafeMetadata(pgFailure);
  assert.equal(meta, 'code=23505, schema=app, table=organizations, constraint=organizations_slug_key, routine=_bt_check_unique');
  assert.equal(meta.includes(arbitrarySecret), false);
  assert.equal(describeSafeMetadata(new Error(arbitrarySecret)), '');

  const fileOnlyPassword = 'file_only_pw_42';
  const fileOnlyEnv = {
    MIGRATION_DATABASE_URL: `postgresql://postgres.hlycqcypnlycidpgkkyb:${fileOnlyPassword}@aws-1-eu-west-1.pooler.supabase.com:5432/postgres?sslmode=require`,
  };
  const redactedMeta = describeSafeMetadata({ code: '23505', constraint: fileOnlyPassword }, fileOnlyEnv);
  assert.equal(redactedMeta, 'code=23505, constraint=[REDACTED]');
  assert.equal(redactedMeta.includes(fileOnlyPassword), false);
});

test('describeError keeps a redacted cause chain and caps the length', () => {
  const failure = new Error('outer operation failed', {
    cause: new Error(`inner ${databaseUrl} rejected ${password}`),
  });
  const detailed = describeError(failure, env);
  assert.match(detailed, /outer operation failed/);
  assert.match(detailed, /caused by:/);
  assert.match(detailed, /\[REDACTED_DATABASE_URL\]/);
  assert.doesNotMatch(detailed, /synthetic/);
  assert.ok(detailed.length <= 600);

  const capped = describeError(new Error('x'.repeat(2000)), env);
  assert.ok(capped.length <= 600);
  assert.ok(capped.endsWith('…'));
});

test('verify-state CLI reports a redacted failure reason', () => {
  const message = `connection refused ${databaseUrl} using ${password}`;
  withPreload([
    "const Module = require('node:module');",
    'const orig = Module._load;',
    'Module._load = function(request, parent, isMain) {',
    "  if (request === 'postgres') return () => { throw new Error(" + JSON.stringify(message) + '); };',
    '  return orig.call(this, request, parent, isMain);',
    '};',
    '',
  ].join('\n'), preload => {
    const result = spawnSync(process.execPath, ['--require', preload, verifyStateScript, 'before'], {
      cwd: root, env: cliEnv(), encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /DEV migration\/catalog verification failed:/);
    assert.match(result.stderr, /\[REDACTED_DATABASE_URL\]/);
    assert.equal(result.stderr.includes(password), false);
    assert.equal(result.stderr.includes(databaseUrl), false);
  });
});

test('verify-state CLI keeps the explicit creator-contract diagnostic', () => {
  const result = spawnSync(process.execPath, [verifyStateScript, 'before'], {
    cwd: root, env: cliEnv({ GYMTRACK_TARGET_ENV: 'unknown' }), encoding: 'utf8', timeout: 15_000,
  });
  assert.equal(result.error, undefined);
  assert.equal(result.status, 1, result.stderr);
  assert.match(result.stderr, /DEV creator contract unverified/);
  assert.doesNotMatch(result.stderr, /DEV migration\/catalog verification failed/);
});

test('run-cli reports a redacted failure reason without echoing credentials', () => {
  const message = `spawn failed ${databaseUrl} using ${password}`;
  withPreload([
    "const childProcess = require('node:child_process');",
    'childProcess.spawnSync = () => { throw new Error(' + JSON.stringify(message) + '); };',
    '',
  ].join('\n'), preload => {
    const result = spawnSync(process.execPath, ['--require', preload, runCliScript, 'migration', 'list'], {
      cwd: root, env: cliEnv(), encoding: 'utf8', timeout: 15_000,
    });
    assert.equal(result.error, undefined);
    assert.equal(result.status, 1, result.stderr);
    assert.match(result.stderr, /Migration CLI failed:/);
    assert.match(result.stderr, /\[REDACTED_DATABASE_URL\]/);
    assert.equal(result.stderr.includes(password), false);
    assert.equal(result.stderr.includes(databaseUrl), false);
  });
});
