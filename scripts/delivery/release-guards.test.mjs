import assert from 'node:assert/strict';
import test from 'node:test';
import {
  PRODUCTION_SECRET_NAMES,
  assertProductionSecretsPresent,
  assertPromotionBaselineStable,
  productionJobWouldRun,
} from './release-guards.mjs';

test('assertProductionSecretsPresent reports missing names without echoing values', () => {
  const env = Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, 'present']));
  assert.doesNotThrow(() => assertProductionSecretsPresent(env));
  for (const name of PRODUCTION_SECRET_NAMES) {
    assert.throws(() => assertProductionSecretsPresent({ ...env, [name]: '' }), (error) => {
      assert.equal(error.message, `Missing production secret: ${name}`);
      return true;
    });
  }
});

test('productionJobWouldRun is true only for the authorized main push with PRODUCTION_ENABLED', () => {
  assert.equal(productionJobWouldRun(), true);
  for (const patch of [
    { repository: 'fork/gymsas' },
    { eventName: 'pull_request' },
    { eventName: 'schedule' },
    { eventName: 'workflow_dispatch' },
    { ref: 'refs/heads/develop' },
    { productionEnabled: 'false' },
    { productionEnabled: '' },
  ]) {
    assert.equal(productionJobWouldRun(patch), false, JSON.stringify(patch));
  }
});

test('promotion stops when either live deployment changed since the release started', () => {
  const state = { vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' } };
  assert.doesNotThrow(() => assertPromotionBaselineStable(state, { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' }));
  for (const current of [{ webBaselineId: 'dpl_w1', apiBaselineId: 'dpl_a0' }, { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a1' }]) {
    assert.throws(() => assertPromotionBaselineStable(state, current), /baseline drifted/);
  }
});
