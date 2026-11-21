/**
 * The frozen-catalog guard decides which candidate catalogs a run may write.
 *
 * A catalog that is already published on a protected branch is frozen: the
 * released bytes must never be rewritten. The guard therefore SKIPS those
 * candidates and only captures the ones that are not published yet.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  CATALOG_DIRECTORY,
  CANDIDATE_MIN_VERSION,
  catalogPathFor,
  candidateVersionsFromMigrations,
  catalogPathsByRef,
  frozenCatalogVersions,
  writableCatalogVersions,
  latestCandidateVersion,
} from './catalog-guard.mjs';

const candidates = ['20261019180000', '20261019200000'];

test('a candidate published on a protected branch is frozen', () => {
  const frozen = frozenCatalogVersions(candidates, {
    'origin/develop': [catalogPathFor('20261019180000')],
    'origin/main': [],
  });
  assert.deepEqual([...frozen].sort(), ['20261019180000']);
});

test('a candidate published on either protected branch is frozen', () => {
  const three = ['20261019140000', '20261019180000', '20261019200000'];
  const frozen = frozenCatalogVersions(three, {
    'origin/develop': [catalogPathFor('20261019140000'), catalogPathFor('20261019180000')],
    'origin/main': [catalogPathFor('20261019200000')],
  });
  assert.deepEqual([...frozen].sort(), ['20261019140000', '20261019180000', '20261019200000']);
});

test('a candidate published nowhere is writable', () => {
  const frozen = frozenCatalogVersions(candidates, {
    'origin/develop': [catalogPathFor('20261019180000')],
    'origin/main': [],
  });
  assert.deepEqual([...writableCatalogVersions(candidates, frozen)].sort(), ['20261019200000']);
});

test('the writable set never contains a frozen version', () => {
  const frozen = frozenCatalogVersions(candidates, {
    'origin/develop': [catalogPathFor('20261019180000')],
    'origin/main': [catalogPathFor('20261019200000')],
  });
  const writable = writableCatalogVersions(candidates, frozen);
  for (const version of frozen) assert.equal(writable.has(version), false);
  assert.equal(writable.size, 0);
});

test('a catalog of another table is not mistaken for a candidate', () => {
  const frozen = frozenCatalogVersions(candidates, {
    'origin/develop': [`${CATALOG_DIRECTORY}/not-a-candidate.json`, `${CATALOG_DIRECTORY}/20261019200000.txt`],
    'origin/main': [],
  });
  assert.equal(frozen.size, 0);
});

test('the catalog path is the repository path of the version', () => {
  assert.equal(catalogPathFor('20261019200000'), 'scripts/db/catalogs/20261019200000.json');
});

test('candidates come from migration versions at or above the boundary, sorted and unique', () => {
  const names = [
    '20260929120000_secure_organizations_runtime.sql',
    '20261019200000_membership_permissions.sql',
    '20260930120000_auth_access_foundation.sql',
    '20261019140000_admin_application_review.sql',
    '20261019200000_duplicate_entry.sql',
    'README.md',
  ];
  assert.deepEqual(candidateVersionsFromMigrations(names), [
    '20260930120000',
    '20261019140000',
    '20261019200000',
  ]);
  assert.equal(CANDIDATE_MIN_VERSION, '20260930120000');
  assert.deepEqual(candidateVersionsFromMigrations(['20260930119999_before.sql'], '20260930120000'), []);
});

test('a missing protected ref contributes no paths without hiding the other ref', () => {
  const listing = ref => {
    if (ref === 'origin/main') throw new Error('fatal: ref not found');
    return [catalogPathFor('20261019200000')];
  };
  const { paths, missing } = catalogPathsByRef(['origin/develop', 'origin/main'], listing);
  assert.deepEqual(missing, ['origin/main']);
  assert.deepEqual(paths['origin/develop'], [catalogPathFor('20261019200000')]);
  assert.deepEqual(paths['origin/main'], []);
  const frozen = frozenCatalogVersions(['20261019200000'], paths);
  assert.deepEqual([...frozen], ['20261019200000']);
});

test('the latest candidate is the greatest registered version', () => {
  assert.equal(latestCandidateVersion(['20261019200000', '20261029080543', '20261020010000']), '20261029080543');
  assert.equal(latestCandidateVersion([]), undefined);
});
