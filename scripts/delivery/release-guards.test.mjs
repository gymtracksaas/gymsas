import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import {
  PRODUCTION_SECRET_NAMES,
  assertLiveSmokePassed,
  assertProductionSecretsPresent,
  assertPromotionBaselineStable,
  assertStagedSmokePassed,
  productionJobWouldRun,
} from './release-guards.mjs';

test('assertProductionSecretsPresent reports missing names without echoing values', () => {
  const env = Object.fromEntries(PRODUCTION_SECRET_NAMES.map((name) => [name, 'present']));
  assert.doesNotThrow(() => assertProductionSecretsPresent(env));
  for (const name of PRODUCTION_SECRET_NAMES) {
    const partial = { ...env, [name]: '' };
    let caught;
    try {
      assertProductionSecretsPresent(partial);
    } catch (error) {
      caught = error;
    }
    assert.ok(caught instanceof Error);
    assert.match(caught.message, /Missing production secret/);
    assert.match(caught.message, new RegExp(name));
    assert.doesNotMatch(caught.message, /=.{8,}/);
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

test('promotion guards fail closed on staged smoke, baseline drift, and live smoke', () => {
  const baseline = {
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' },
    stagedSmoke: { passed: false },
  };
  assert.throws(() => assertStagedSmokePassed(baseline), /staged smoke/);
  assert.doesNotThrow(() => assertStagedSmokePassed({ ...baseline, stagedSmoke: { passed: true } }));

  const ready = {
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' },
    stagedSmoke: { passed: true },
  };
  assert.throws(
    () => assertPromotionBaselineStable(ready, { webBaselineId: 'dpl_w1', apiBaselineId: 'dpl_a0' }),
    /baseline drifted/,
  );
  assert.throws(
    () => assertPromotionBaselineStable(ready, { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a1' }),
    /baseline drifted/,
  );
  assert.doesNotThrow(() => assertPromotionBaselineStable(ready, { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' }));

  assert.throws(() => assertLiveSmokePassed({ liveSmoke: { passed: false } }), /live smoke/);
  assert.doesNotThrow(() => assertLiveSmokePassed({ liveSmoke: { passed: true } }));
});

test('partial promotion scenarios: API-only success still blocks when web smoke or live checks fail', () => {
  const afterApiPromote = {
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0', stagedWebId: 'dpl_w1', stagedApiId: 'dpl_a1' },
    stagedSmoke: { passed: true },
    liveSmoke: { passed: false },
  };
  assert.throws(() => assertLiveSmokePassed(afterApiPromote), /live smoke/);

  const sqlOnlySuccess = {
    sql: { throughVersion: '20261205011137' },
    vercel: { webBaselineId: 'dpl_w0', apiBaselineId: 'dpl_a0' },
    stagedSmoke: { passed: false },
  };
  assert.throws(() => assertStagedSmokePassed(sqlOnlySuccess), /staged smoke/);
});