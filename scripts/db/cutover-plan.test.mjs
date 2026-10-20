import test from 'node:test';
import assert from 'node:assert/strict';

import { buildMigrationPlan } from './cutover-plan.mjs';

const manifest = {
  '20261019130000_demo_requests.sql': 'a'.repeat(64),
  '20261019140000_admin_application_review.sql': 'b'.repeat(64),
  '20261019170000_demo_request_receipts.sql': 'c'.repeat(64),
  '20261019180000_admin_application_review_isolation.sql': 'd'.repeat(64),
};

test('the plan installs the registered prefix up to the boundary and stops there', () => {
  const plan = buildMigrationPlan({
    manifest,
    appliedHistory: ['20261019130000', '20261019140000'],
    throughVersion: '20261019170000',
  });
  assert.equal(plan.boundary, '20261019170000');
  assert.deepEqual(plan.alreadyApplied.map((entry) => entry.version), [
    '20261019130000',
    '20261019140000',
  ]);
  assert.deepEqual(plan.pending.map((entry) => entry.version), ['20261019170000']);
  assert.equal(
    plan.pending.some((entry) => entry.version === '20261019180000'),
    false,
    'the plan must never carry a version past the boundary',
  );
  assert.equal(plan.checksums['20261019170000_demo_request_receipts.sql'], 'c'.repeat(64));
});

test('a second stage resumes from the actual applied boundary', () => {
  const plan = buildMigrationPlan({
    manifest,
    appliedHistory: ['20261019130000', '20261019140000', '20261019170000'],
    throughVersion: '20261019180000',
  });
  assert.deepEqual(plan.pending.map((entry) => entry.version), ['20261019180000']);
  assert.equal(plan.alreadyApplied.length, 3);
});

test('a boundary earlier than the applied head is refused', () => {
  assert.throws(
    () => buildMigrationPlan({
      manifest,
      appliedHistory: ['20261019130000', '20261019140000', '20261019170000'],
      throughVersion: '20261019140000',
    }),
    /behind the applied migration history/,
  );
  assert.throws(
    () => buildMigrationPlan({
      manifest,
      appliedHistory: ['20261019130000', '20261019140000'],
      throughVersion: '20261019130000',
    }),
    /behind the applied migration history/,
  );
  // The boundary that *is* the applied head is allowed: it re-verifies the
  // boundary and installs nothing.
  assert.doesNotThrow(() =>
    buildMigrationPlan({
      manifest,
      appliedHistory: ['20261019130000'],
      throughVersion: '20261019130000',
    }),
  );
});

test('a boundary equal to the applied head is allowed and installs nothing', () => {
  const plan = buildMigrationPlan({
    manifest,
    appliedHistory: ['20261019130000', '20261019140000'],
    throughVersion: '20261019140000',
  });
  assert.equal(plan.boundary, '20261019140000');
  assert.deepEqual(plan.pending, []);
  assert.equal(plan.alreadyApplied.length, 2);
});

test('an unknown boundary is refused', () => {
  assert.throws(
    () => buildMigrationPlan({ manifest, appliedHistory: [], throughVersion: '20261019999999' }),
    /Unknown migration boundary/,
  );
  assert.throws(
    () => buildMigrationPlan({ manifest, appliedHistory: [], throughVersion: 'not-a-version' }),
    /Unknown migration boundary/,
  );
});

test('a history gap is refused', () => {
  assert.throws(
    () => buildMigrationPlan({
      manifest,
      appliedHistory: ['20261019130000', '20261019170000'],
      throughVersion: '20261019180000',
    }),
    /not a prefix/,
  );
  assert.throws(
    () => buildMigrationPlan({
      manifest,
      appliedHistory: ['20260928225500'],
      throughVersion: '20261019180000',
    }),
    /not registered/,
  );
});

test('a manifest with an invalid name, checksum or order is refused', () => {
  assert.throws(
    () => buildMigrationPlan({
      manifest: { 'not-a-migration.sql': 'a'.repeat(64) },
      appliedHistory: [],
      throughVersion: '20261019170000',
    }),
    /name is invalid/,
  );
  assert.throws(
    () => buildMigrationPlan({
      manifest: { '20261019170000_demo_request_receipts.sql': 'short' },
      appliedHistory: [],
      throughVersion: '20261019170000',
    }),
    /checksum is invalid/,
  );
  assert.throws(
    () => buildMigrationPlan({
      manifest: {
        '20261019170000_demo_request_receipts.sql': 'a'.repeat(64),
        '20261019170000_demo_request_receipts_duplicate.sql': 'b'.repeat(64),
        '20261019180000_admin_application_review_isolation.sql': 'c'.repeat(64),
      },
      appliedHistory: [],
      throughVersion: '20261019180000',
    }),
    /not unique and ordered/,
  );
});
