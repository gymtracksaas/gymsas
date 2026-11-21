import test from 'node:test';
import assert from 'node:assert/strict';
import { harnessBoots, phaseSummary, publicReceipt } from '../qa/public-receipt.mjs';

const sha = 'a'.repeat(40);

test('publication allows only source identity, fixed outcomes, numeric counts and allowlisted phases', () => {
  const manifest = {
    source: { sha },
    exitCode: 1,
    error: 'password-secret',
    phases: [
      { command: ['build:api'], durationMs: 1200.4, exitCode: 0 },
      { command: ['build:web'], durationMs: 3400.6, exitCode: 0 },
      { command: ['exec', 'playwright', 'test', '--config', '/private/runner/playwright.config.ts'], durationMs: 5600, exitCode: 1 },
      { command: ['shell', '/private/evidence.json'], durationMs: 1, exitCode: 0 },
    ],
    summary: { selected: 2, passed: 1, failed: 1, skipped: 0, tests: ['password-secret'], durationMs: 'password-secret' },
  };
  const lifecycle = [
    JSON.stringify({ event: 'harness-start' }),
    JSON.stringify({ event: 'cleanup', resource: 'API process', status: 'passed' }),
    '{"event":"harness-start"',
    '',
    JSON.stringify({ event: 'harness-start' }),
  ].join('\n');
  const receipt = publicReceipt(manifest, sha, lifecycle);
  assert.deepEqual(receipt, {
    sourceSha: sha,
    result: 'failed',
    counts: { selected: 2, passed: 1, failed: 1, skipped: 0 },
    timings: { apiBuildMs: 1200, webBuildMs: 3401, playwrightMs: 5600 },
    harnessBoots: 2,
    lastCompletedPhase: 'playwright',
  });
  assert.doesNotMatch(JSON.stringify(receipt), /private|secret|password|evidence|error/i);
});

test('a successful receipt requires complete discovered inventory', () => {
  const manifest = { source: { sha }, exitCode: 0, discovered: 2, phases: [{ command: ['exec', 'playwright', 'test'], durationMs: 10, exitCode: 0 }], summary: { selected: 2, passed: 2, failed: 0, skipped: 0, errors: [] } };
  const receipt = publicReceipt(manifest, sha);
  assert.equal(receipt.result, 'passed');
  assert.deepEqual(receipt.timings, { playwrightMs: 10 });
  assert.equal(receipt.harnessBoots, 0);
  assert.equal(receipt.lastCompletedPhase, 'playwright');
  assert.equal(publicReceipt({ ...manifest, discovered: 3 }, sha).result, 'failed');
  assert.equal(publicReceipt({ ...manifest, discovered: undefined }, sha).result, 'failed');
});

test('an unavailable manifest stays incomplete and still counts only lifecycle boots', () => {
  const receipt = publicReceipt(undefined, sha, JSON.stringify({ event: 'harness-start' }));
  assert.deepEqual(receipt, { sourceSha: sha, result: 'incomplete', counts: {}, timings: {}, harnessBoots: 1 });
  assert.throws(() => publicReceipt({ source: { sha: 'b'.repeat(40) } }, sha), /does not match/);
  assert.equal(publicReceipt({ source: { sha }, exitCode: 0, summary: { selected: 1, passed: 1, failed: 0, skipped: 0, errors: ['private failure'] } }, sha).result, 'failed');
});

test('phase timings ignore unrecognized commands and malformed durations', () => {
  assert.deepEqual(phaseSummary([
    { command: ['build:api'], durationMs: -1 },
    { command: ['build:web'], durationMs: 'slow' },
    { command: ['exec', 'pwsh'], durationMs: 5 },
    { durationMs: 5 },
    { command: ['exec', 'playwright', 'test'], durationMs: 7.6 },
  ]), { timings: { playwrightMs: 8 }, lastCompletedPhase: 'playwright' });
  assert.equal(harnessBoots(''), 0);
  assert.equal(harnessBoots('{"event":"harness-start"}\n{"event":"harness-start"}\n'), 2);
});
