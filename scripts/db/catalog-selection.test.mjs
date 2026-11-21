import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';

import { CANDIDATE_MIN_VERSION, candidateVersionsFromMigrations } from './catalog-guard.mjs';
import { latestRegisteredVersion, resolveCatalogVersion } from './catalog-version.mjs';
import { PG17_DEFAULT_BIN, localPostgres17Bin } from './local-catalog-generation.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

test('candidate discovery over the real migration directory matches the registered history', () => {
  const names = readdirSync(new URL('../../supabase/migrations/', import.meta.url)).filter(name => name.endsWith('.sql'));
  const candidates = candidateVersionsFromMigrations(names);
  const expected = registeredMigrationVersions().filter(version => version >= CANDIDATE_MIN_VERSION);
  assert.deepEqual(candidates, expected);
  assert.ok(candidates.length > 0);
});

test('the default catalog version is the latest registered migration, not a pinned DEV prefix', () => {
  const manifest = JSON.parse(readFileSync(new URL('../../supabase/migrations/manifest.json', import.meta.url), 'utf8'));
  const latest = Object.keys(manifest).map(name => name.slice(0, 14)).sort().at(-1);
  assert.equal(latestRegisteredVersion(), latest);
  assert.equal(latestRegisteredVersion(), registeredMigrationVersions().at(-1));
  const source = readFileSync(new URL('./verify-api-runtime.mjs', import.meta.url), 'utf8');
  assert.match(source, /latestRegisteredVersion\(\)/);
  assert.doesNotMatch(source, /const defaultCatalogVersion\s*=\s*'\d{14}'/);
});

test('an explicit catalog version still overrides the manifest default', () => {
  const latest = latestRegisteredVersion();
  assert.equal(resolveCatalogVersion([], latest), latest);
  assert.equal(resolveCatalogVersion(['--catalog-version=20261019170000'], latest), '20261019170000');
  assert.equal(resolveCatalogVersion(['--catalog-version=not-a-version'], latest), null);
  assert.equal(resolveCatalogVersion(['--catalog-version=20261019170000', 'extra'], latest), null);
});

test('local PostgreSQL 17 discovery honours the configured binary and fails closed', () => {
  const calls = [];
  const run = (program, args) => {
    calls.push([program, args]);
    return 'PostgreSQL 17.11 on x86_64-pc-linux-gnu';
  };
  assert.equal(localPostgres17Bin({}, run), PG17_DEFAULT_BIN);
  assert.deepEqual(calls.at(-1), [`${PG17_DEFAULT_BIN}/postgres`, ['--version']]);
  assert.equal(localPostgres17Bin({ GYMTRACK_TEST_PG_BIN: '/opt/pg17' }, run), '/opt/pg17');
  assert.deepEqual(calls.at(-1), ['/opt/pg17/postgres', ['--version']]);
  assert.equal(localPostgres17Bin({}, () => 'PostgreSQL 16.4'), null);
  assert.equal(localPostgres17Bin({}, () => { throw new Error('missing'); }), null);
});
