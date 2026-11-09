import test from 'node:test';
import assert from 'node:assert/strict';
import { runTrustedProcess, sanitizeTrustedEnv, capabilityAllowlist, trustedPath } from './trusted-process.mjs';

const printEnv = key => `process.stdout.write(process.env[${JSON.stringify(key)}] ?? 'absent')`;
const runNode = script => String(
  runTrustedProcess('node', ['--input-type=module', '-e', script], { encoding: 'utf8' }),
);

test('candidate PATH, NODE_OPTIONS and credentials never reach the child', () => {
  const parent = {
    ...process.env,
    PATH: '/untrusted/candidate/bin',
    NODE_OPTIONS: '--require /untrusted/evil.mjs',
    LD_PRELOAD: '/untrusted/evil.so',
    SOPS_AGE_KEY: 'synthetic-canary-secret',
    VERCEL_TOKEN: 'synthetic-canary-secret',
    MIGRATION_DATABASE_URL: 'postgres://synthetic/canary',
  };
  assert.equal(runNode(printEnv('NODE_OPTIONS')), 'absent');
  assert.equal(runNode(printEnv('LD_PRELOAD')), 'absent');
  assert.equal(runNode(printEnv('SOPS_AGE_KEY')), 'absent');
  assert.equal(runNode(printEnv('VERCEL_TOKEN')), 'absent');
  assert.equal(runNode(printEnv('MIGRATION_DATABASE_URL')), 'absent');
  const path = runNode(printEnv('PATH'));
  assert.equal(path, trustedPath);
  assert.ok(!path.includes('/untrusted'));
});

test('capabilities receive only their narrow allowlist; no union exists', () => {
  const parent = { SOPS_AGE_KEY: 'sops-canary', VERCEL_TOKEN: 'vercel-canary', GITLAB_CONFIG_READ_TOKEN: 'gitlab-canary', MSG: 'x' };
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).SOPS_AGE_KEY, 'sops-canary');
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).VERCEL_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('sops', {}, parent).GITLAB_CONFIG_READ_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('hosting', {}, parent).VERCEL_TOKEN, 'vercel-canary');
  assert.equal(sanitizeTrustedEnv('hosting', {}, parent).SOPS_AGE_KEY, undefined);
  assert.equal(sanitizeTrustedEnv('default', {}, parent).SOPS_AGE_KEY, undefined);
  assert.equal(sanitizeTrustedEnv('git-remote', {}, parent).GITLAB_CONFIG_READ_TOKEN, 'gitlab-canary');
  assert.equal(sanitizeTrustedEnv('git-remote', {}, parent).VERCEL_TOKEN, undefined);
  assert.equal(sanitizeTrustedEnv('sql', { MIGRATION_DATABASE_URL: 'u' }, parent).MIGRATION_DATABASE_URL, 'u');
  assert.equal(sanitizeTrustedEnv('sql', { MIGRATION_DATABASE_URL: 'u' }, parent).SOPS_AGE_KEY, undefined);
});

test('explicitly supplied loader env is denied, unknown programs and capabilities fail', () => {
  assert.throws(() => sanitizeTrustedEnv('default', { NODE_OPTIONS: 'x' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('default', { LD_PRELOAD: 'x' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('default', { GIT_CONFIG_COUNT: '1' }), /denied/i);
  assert.throws(() => sanitizeTrustedEnv('git-remote', { GIT_ASKPASS: 'relative/askpass' }), /absolute/);
  assert.throws(() => sanitizeTrustedEnv('everything', {}), /Unknown capability/);
  assert.throws(() => runTrustedProcess('arbitrary', []), /Unapproved executable/);
  assert.throws(() => runTrustedProcess('git', 'not-array'), /Arguments/);
  assert.throws(() => runTrustedProcess('git', ['--version'], { shell: true }), /Shell/);
});

test('shell:false keeps argument metacharacters literal and legacy callers keep working', () => {
  // A shell would interpret "; " as a command separator; with no shell the
  // argument is inert data (git rejects the unknown arg, proving no shell ran).
  assert.throws(() => runTrustedProcess('git', ['--version; echo pwned'], { encoding: 'utf8' }));
  assert.match(String(runTrustedProcess('git', ['--version'], { encoding: 'utf8' })), /^git version /);
  assert.match(String(runTrustedProcess('git', ['--version'], { encoding: 'utf8', env: { PATH: '/untrusted' } })), /^git version /);
  for (const allowed of ['HOME', 'LANG', 'LC_ALL', 'TZ', 'TMPDIR']) assert.ok(capabilityAllowlist.default.includes(allowed));
  for (const cap of ['sops', 'hosting', 'sql', 'git-remote']) assert.ok(!capabilityAllowlist[cap].includes('NODE_OPTIONS'));
});
