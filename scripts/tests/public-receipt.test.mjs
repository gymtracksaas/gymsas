import test from 'node:test';
import assert from 'node:assert/strict';
import { publicReceipt } from '../qa/public-receipt.mjs';

test('publication preserves the receipt shape for manifests without phases', () => {
  const sha = 'a'.repeat(40);
  const receipt = publicReceipt({ source: { sha }, exitCode: 1, error: 'password-secret', summary: { selected: 2, passed: 1, failed: 1, skipped: 0, tests: ['password-secret'], durationMs: 'password-secret' } }, sha);
  assert.deepEqual(receipt, { sourceSha: sha, result: 'failed', counts: { selected: 2, passed: 1, failed: 1, skipped: 0 } });
  assert.equal(publicReceipt(undefined, sha).result, 'incomplete');
  assert.throws(() => publicReceipt({ source: { sha: 'b'.repeat(40) } }, sha), /does not match/);
  assert.equal(publicReceipt({ source: { sha }, exitCode: 0, summary: { selected: 1, passed: 1, failed: 0, skipped: 0, errors: ['private failure'] } }, sha).result, 'failed');
});

test('a successful receipt requires complete discovered inventory', () => {
  const sha = 'a'.repeat(40);
  const manifest = { source: { sha }, exitCode: 0, discovered: 2, summary: { selected: 2, passed: 2, failed: 0, skipped: 0, errors: [] } };
  assert.equal(publicReceipt(manifest, sha).result, 'passed');
  assert.equal(publicReceipt({ ...manifest, discovered: 3 }, sha).result, 'failed');
  assert.equal(publicReceipt({ ...manifest, discovered: undefined }, sha).result, 'failed');
});

test('publication includes only fixed phase labels, numeric timings and binary exit codes', () => {
  const sha = 'a'.repeat(40);
  const manifest = {
    source: { sha },
    phases: [
      { command: ['build:api'], durationMs: 0, exitCode: 0 },
      { command: ['build:web'], durationMs: 12.5, exitCode: 0 },
      {
        command: ['exec', 'playwright', 'test', '--config', '/private/playwright.config.ts', '--grep=password-secret'],
        durationMs: 30.25,
        exitCode: 17,
        log: 'private runner log',
      },
    ],
  };
  const runner = { phase: 'runner', durationMs: 30.25, exitCode: 1 };
  const receipt = publicReceipt(manifest, sha);
  assert.deepEqual(receipt.phases, [
    { phase: 'build:api', durationMs: 0, exitCode: 0 },
    { phase: 'build:web', durationMs: 12.5, exitCode: 0 },
    runner,
  ]);
  assert.doesNotMatch(JSON.stringify(receipt), /command|playwright|--config|\/private\/|password-secret|private runner log/);
  assert.deepEqual(publicReceipt({ ...manifest, phases: [manifest.phases[2]] }, sha).phases, [runner]);
});

test('publication drops malformed phases and omits an empty phase list', () => {
  const sha = 'a'.repeat(40);
  const valid = { command: ['build:api'], durationMs: 1, exitCode: 0 };
  const malformed = [
    null,
    { ...valid, command: 'build:api' },
    { ...valid, command: ['build:api-private'] },
    { ...valid, command: ['exec', 'playwright', 'install'] },
    { ...valid, command: ['exec', 'playwright', 'test', '--list', '--reporter=json'] },
    ...[NaN, Infinity, -1, '1', null].map(durationMs => ({ ...valid, durationMs })),
    ...[undefined, Infinity, 0.5, '0'].map(exitCode => ({ ...valid, exitCode })),
  ];
  assert.deepEqual(publicReceipt({ source: { sha }, phases: [...malformed, valid] }, sha).phases, [
    { phase: 'build:api', durationMs: 1, exitCode: 0 },
  ]);
  for (const phases of [undefined, [], {}, malformed]) {
    assert.equal(Object.hasOwn(publicReceipt({ source: { sha }, phases }, sha), 'phases'), false);
  }
});

test('publication binds the workflow run when supplied and rejects malformed run IDs', () => {
  const sha = 'a'.repeat(40);
  const manifest = { source: { sha }, exitCode: 0, discovered: 1, summary: { selected: 1, passed: 1, failed: 0, skipped: 0, errors: [] } };
  assert.deepEqual(publicReceipt(manifest, sha, '50837765428'), {
    sourceSha: sha,
    runId: '50837765428',
    result: 'passed',
    counts: { selected: 1, passed: 1, failed: 0, skipped: 0 },
  });
  for (const runId of ['', 'run-1', '123 456', 123]) {
    assert.throws(() => publicReceipt(manifest, sha, runId), /run ID/);
  }
});
