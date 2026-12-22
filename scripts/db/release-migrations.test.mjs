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

test('a release plan lists what main lacks and what the production job refuses', () => {
  const plan = planReleaseMigrations({ released: manifest(first), candidate: manifest(first, second, third), readSql });
  assert.equal(plan.from, '20260101000000');
  assert.deepEqual(plan.pending.map(({ name }) => name), [second, third]);
  assert.deepEqual(plan.refused.map(({ name }) => name), [third]);
});

test('a release plan refuses a candidate that lacks a migration from main', () => {
  assert.throws(
    () => planReleaseMigrations({ released: manifest(first, second), candidate: manifest(first, third), readSql }),
    /is not registered/,
  );
});

test('only a pull request to main warns about SQL that needs the manual procedure', () => {
  const versions = registeredMigrationVersions();
  const released = manifest(...versions.slice(0, -1).map((version) => `${version}_released.sql`));
  assert.deepEqual(manifestVersions(released), versions.slice(0, -1));
  const outputFor = (base, sql) => {
    const lines = [];
    main({ env: { GITHUB_BASE_REF: base }, log: (line) => lines.push(line), released, readSql: () => sql });
    return lines.join('\n');
  };
  assert.match(outputFor('main', 'DROP TABLE app.sites;'), new RegExp(`1 waiting[\\s\\S]+::warning .*${versions.at(-1)}_`));
  assert.doesNotMatch(outputFor('develop', 'DROP TABLE app.sites;'), /::warning/);
  assert.doesNotMatch(outputFor('main', 'SELECT 1;'), /::warning/);
});
