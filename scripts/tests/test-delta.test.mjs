import test from 'node:test';
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';

const require = createRequire(import.meta.url);
const { classifyTestFile, formatAdvisory, parseTestDelta } = require('../test-delta.cjs');

test('classifyTestFile maps Gymtrack test paths and ignores non-test files', () => {
  assert.equal(classifyTestFile('tests/e2e/member-permissions/owner-journey.spec.ts'), 'e2e');
  assert.equal(classifyTestFile('apps/api/test/database-security.integration.test.ts'), 'database');
  assert.equal(classifyTestFile('apps/api/test/payments-module.e2e-spec.ts'), 'integration');
  assert.equal(classifyTestFile('apps/api/src/auth/supabase-jwt.spec.ts'), 'unit');
  assert.equal(classifyTestFile('apps/web/src/lib/ui/presentation.test.mjs'), 'unit');
  assert.equal(classifyTestFile('scripts/dev/check-test-hygiene.test.mjs'), 'unit');
  assert.equal(classifyTestFile('apps/server/src/foo.test.ts'), null);
  assert.equal(classifyTestFile('apps/web/src/app/page.tsx'), null);
});

test('parseTestDelta counts only start-of-line test declarations and ignores RegExp.test()', () => {
  const diff = [
    'diff --git a/apps/web/src/lib/ui/sample.test.mjs b/apps/web/src/lib/ui/sample.test.mjs',
    '--- a/apps/web/src/lib/ui/sample.test.mjs',
    '+++ b/apps/web/src/lib/ui/sample.test.mjs',
    '@@ -1,5 +1,1 @@',
    '-test("removed case", () => {',
    '-  assert.equal(/foo/.test(source), false);',
    '-  assert.equal(pattern.test(value), true);',
    '-});',
    '+it("added case", () => {});',
  ].join('\n');

  const result = parseTestDelta(diff, []);
  assert.equal(result.stats.unit.removedTests, 1);
  assert.equal(result.stats.unit.addedTests, 1);
  assert.equal(result.netTests, 0);
  assert.equal(result.triggered, false);
});

test('generic table declarations count toward the test delta', () => {
  const file = 'apps/api/src/sample.spec.ts';
  const diff = [
    `diff --git a/${file} b/${file}`,
    `--- a/${file}`,
    `+++ b/${file}`,
    '@@ -0,0 +1 @@',
    "+it.each<Row>(rows)('handles $name', handler);",
  ].join('\n');
  assert.equal(parseTestDelta(diff).stats.unit.addedTests, 1);
});

test('a new web browser test gets the browser-cost advisory', () => {
  const file = 'apps/web/test-support/sample.browser.test.mjs';
  assert.equal(classifyTestFile(file), 'e2e');
  const result = parseTestDelta('', [file]);
  assert.deepEqual(result.addedBrowserFiles, [file]);
  assert.match(formatAdvisory(result, 'base...head'), /ADVISORY \(Browser\/E2E\)/);
});
