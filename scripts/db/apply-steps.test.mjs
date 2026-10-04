import test from 'node:test';
import assert from 'node:assert/strict';
import { applySteps } from './apply-steps.mjs';

const expected = [
  'scripts/db/run-cli.mjs migration list',
  'scripts/db/verify-state.mjs before',
  'scripts/db/run-cli.mjs db push --dry-run --skip-vault',
  'scripts/db/verify-state.mjs before',
  'scripts/ci/assert-current-head.mjs',
  'verify files',
  'scripts/db/run-cli.mjs db push --yes --skip-vault',
  'scripts/db/run-cli.mjs migration list',
  'scripts/db/verify-state.mjs after',
];
test('CI application rechecks current head and files immediately before writing', async () => {
  const calls = [];
  await applySteps({ run: async (...args) => calls.push(args.join(' ')), manual: false, verifyFiles: () => calls.push('verify files') });
  assert.deepEqual(calls, expected);
});
test('any failed preflight prevents application, including stale head and changed SQL', async () => {
  for (const failure of expected.slice(0, 6)) {
    const calls = [];
    const record = command => { calls.push(command); if (command === failure) throw new Error('fixture failure'); };
    await assert.rejects(applySteps({ run: async (...args) => record(args.join(' ')), manual: false, verifyFiles: () => record('verify files') }));
    assert.ok(!calls.some(command => command.includes('--yes')));
  }
});
test('manual application retains catalog checks, dry-run and checksum checks without CI head', async () => {
  const calls = [];
  await applySteps({ run: async (...args) => calls.push(args.join(' ')), manual: true, verifyFiles: () => calls.push('verify files') });
  assert.deepEqual(calls, expected.filter(command => !command.includes('assert-current-head')));
});
