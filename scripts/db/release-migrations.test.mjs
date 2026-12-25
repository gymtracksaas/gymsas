import test from 'node:test';
import assert from 'node:assert/strict';

import { main, manifestVersions, planReleaseMigrations } from './release-migrations.mjs';
import { registeredMigrationVersions } from './verify-state.mjs';

const checksum = 'a'.repeat(64);
const manifest = (...names) => Object.fromEntries(names.map((name) => [name, checksum]));
const first = '20260101000000_first.sql';
const second = '20260102000000_second.sql';
const third = '20260103000000_third.sql';
const readSql = (name) => (name === third ? 'DROP TRIGGER sync ON app.sites;' : 'CREATE INDEX sites_idx ON app.sites (id);');

test('a release plan lists what main lacks and what still needs a review', () => {
  const plan = (reviews) => planReleaseMigrations({
    released: manifest(first), candidate: manifest(first, second, third), readSql, reviews,
  });
  const unreviewed = plan({});
  assert.equal(unreviewed.from, '20260101000000');
  assert.deepEqual(unreviewed.pending.map(({ name }) => name), [second, third]);
  assert.deepEqual(unreviewed.refused.map(({ name }) => name), [third]);
  const reviewed = plan({ [third]: { checksum, risks: ['DROP'], reason: 'Replaced in the same file.' } });
  assert.deepEqual(reviewed.risky.map(({ name }) => name), [third]);
  assert.deepEqual(reviewed.refused, []);
});

test('a release plan refuses a candidate that lacks a migration from main', () => {
  assert.throws(
    () => planReleaseMigrations({ released: manifest(first, second), candidate: manifest(first, third), readSql, reviews: {} }),
    /is not registered/,
  );
});

test('only a pull request to main fails on SQL that nobody reviewed', () => {
  const versions = registeredMigrationVersions();
  const released = manifest(...versions.slice(0, -1).map((version) => `${version}_released.sql`));
  assert.deepEqual(manifestVersions(released), versions.slice(0, -1));
  const runFor = (base, sql) => {
    const lines = [];
    const passed = main({ env: { GITHUB_BASE_REF: base }, log: (line) => lines.push(line), released, readSql: () => sql, reviews: {} });
    return { passed, output: lines.join('\n') };
  };
  const refused = runFor('main', 'DROP TABLE app.sites;');
  assert.equal(refused.passed, false);
  assert.match(refused.output, new RegExp(`1 waiting[\\s\\S]+::error .*${versions.at(-1)}_`));
  assert.equal(runFor('develop', 'DROP TABLE app.sites;').passed, true);
  assert.equal(runFor('main', 'SELECT 1;').passed, true);
});
