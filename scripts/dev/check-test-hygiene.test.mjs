import test from 'node:test';
import assert from 'node:assert/strict';
import { testHygieneViolations } from './check-test-hygiene.mjs';
import { isAllowedComment } from './check-diff-standards.mjs';

test('quarantine comments reject #0 and accept positive issue ids', () => {
  const withZero = [
    '// quarantine: #0 placeholder reason',
    'test.skip("skipped", () => {});',
  ].join('\n');
  const withReal = [
    '// quarantine: #109 tracked burn-down',
    'test.skip("skipped", () => {});',
  ].join('\n');

  assert.equal(testHygieneViolations(withZero, 'apps/web/src/a.test.mjs').length, 1);
  assert.deepEqual(testHygieneViolations(withReal, 'apps/web/src/a.test.mjs'), []);
  assert.equal(isAllowedComment('// quarantine: #0 placeholder reason'), false);
  assert.equal(isAllowedComment('// quarantine: #109 tracked burn-down'), true);
});

test('forbids .only unconditionally even with a quarantine comment', () => {
  const source = [
    '// quarantine: #109 cannot quarantine .only',
    'it.only("focused", () => {});',
  ].join('\n');
  assert.equal(testHygieneViolations(source, 'apps/api/src/a.spec.ts').length, 1);
});

test('flags timeouts, retries, wall-clock deltas, real-time sleeps, and browser waits', () => {
  const source = [
    'test.setTimeout(60000);',
    'test("t", { retry: 2 }, async () => {',
    '  const started = Date.now();',
    '  await new Promise((r) => setTimeout(r, 10));',
    '  await page.evaluate(() => requestAnimationFrame(() => {}));',
    '  expect(Date.now() - started).toBeLessThan(1000);',
    '});',
  ].join('\n');
  const hits = testHygieneViolations(source, 'tests/e2e/sample.spec.ts');
  assert.equal(hits.length, 5);
});
