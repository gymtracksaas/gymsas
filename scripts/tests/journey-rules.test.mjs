import test from 'node:test';
import assert from 'node:assert/strict';
import { violations } from '../qa/check-journey-rules.mjs';

test('journey rules inspect syntax without mistaking cleanup, strings or comments for browser actions', () => {
  assert.equal(violations(`test.only('case', () => {}); test.describe.skip('group', () => {}); await page.waitForTimeout(10); await button.click({force: true});`).length, 4);
  assert.deepEqual(violations(`rmSync(path, {force: true}); const text = 'test.skip('; // page.waitForTimeout(10)
await expect(button).toBeVisible();`), []);
});

test('legacy quarantine permits a scoped skip but never a focused run', () => {
  assert.deepEqual(violations(`// quarantine: #109 requires external fixtures
test.skip('external account', () => {});
// quarantine: #109 requires external fixtures
test.only('focused', () => {});`), ['journey.ts:4: only']);
});
