import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCurrentMain, assertDeliveryLatch, assertReleaseAgreement } from './guards.mjs';

const appSha = 'a'.repeat(40);
const configSha = 'b'.repeat(40);

test('accepts only the exact current main SHA for delivery', () => {
  assert.deepEqual(assertCurrentMain({ branchName: 'main', commitSha: appSha, mainSha: appSha }), {
    commitSha: appSha,
    mainSha: appSha,
  });
  assert.throws(() => assertCurrentMain({ branchName: 'main', commitSha: appSha, mainSha: 'c'.repeat(40) }), /stale/);
  assert.throws(() => assertCurrentMain({ branchName: 'feature', commitSha: appSha, mainSha: appSha }), /only from main/);
});

test('fails closed until the previous DEV delivery explicitly succeeded', () => {
  assert.equal(assertDeliveryLatch({ priorDeliveryStatus: 'success' }), undefined);
  assert.throws(() => assertDeliveryLatch({ priorDeliveryStatus: 'failed' }), /latch is closed/);
  assert.throws(() => assertDeliveryLatch({ priorDeliveryStatus: undefined }), /latch is closed/);
});

test('requires exact release pinning and three distinct matching agreements', () => {
  const manifest = {
    appSha,
    configSha,
    target: 'prod',
    migrations: ['20260928100000_wave_zero.sql'],
    agreements: ['fixture-user-1', 'fixture-user-2', 'fixture-user-3'].map((developerId) => ({
      developerId,
      appSha,
      configSha,
      recordedAtUtc: '2026-09-28T10:00:00Z',
    })),
  };
  assert.equal(assertReleaseAgreement(manifest, {
    appSha,
    configSha,
    target: 'prod',
    migrations: ['20260928100000_wave_zero.sql'],
  }), true);
  assert.throws(() => assertReleaseAgreement(manifest, { appSha: 'd'.repeat(40), configSha, target: 'prod' }), /does not pin/);
  assert.throws(() => assertReleaseAgreement({ ...manifest, agreements: manifest.agreements.slice(0, 2) }, { appSha, configSha, target: 'prod' }), /Exactly three/);
  assert.throws(() => assertReleaseAgreement({ ...manifest, agreements: [manifest.agreements[0], manifest.agreements[0], manifest.agreements[2]] }, { appSha, configSha, target: 'prod' }), /distinct developers/);
  assert.throws(() => assertReleaseAgreement({ ...manifest, migrations: [
    '20260928110000_wave_zero_followup.sql',
    '20260928100000_wave_zero.sql',
  ] }, { appSha, configSha, target: 'prod' }), /ordered SQL migration/);
});
