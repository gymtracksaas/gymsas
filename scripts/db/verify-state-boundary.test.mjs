/**
 * Pure boundary handling for migration history prefixes.
 *
 * `migrationVersionsThrough` turns an explicit operator boundary into the
 * inclusive registered migration prefix. An omitted boundary keeps the normal
 * full-history behavior. Every invalid supplied value must fail before any
 * database session is opened.
 */
import test from 'node:test';
import assert from 'node:assert/strict';

import { registeredMigrationVersions, migrationVersionsThrough } from './verify-state.mjs';

const versions = registeredMigrationVersions();

test('omitted boundary returns the full registered history', () => {
  assert.ok(typeof migrationVersionsThrough === 'function', 'migrationVersionsThrough is not exported yet');
  assert.deepEqual(migrationVersionsThrough(), versions);
});

test('first registered boundary returns an inclusive one-element prefix', () => {
  assert.deepEqual(migrationVersionsThrough(versions[0]), [versions[0]]);
});

test('intermediate registered boundary returns an inclusive prefix', () => {
  const middleIndex = Math.floor(versions.length / 2);
  assert.deepEqual(
    migrationVersionsThrough(versions[middleIndex]),
    versions.slice(0, middleIndex + 1),
  );
});

test('latest registered boundary returns the full registered history', () => {
  assert.deepEqual(migrationVersionsThrough(versions.at(-1)), [...versions]);
});

test('an unknown 14-digit boundary throws', () => {
  assert.throws(() => migrationVersionsThrough('99991231235959'), /Unknown migration boundary\./);
});

test('malformed boundaries throw', () => {
  for (const boundary of ['2026', '2026101918000', '202610191800000', 'not-a-version', '2026-10-19', '']) {
    assert.throws(() => migrationVersionsThrough(boundary), /Unknown migration boundary\./);
  }
});

test('whitespace-padded boundaries throw', () => {
  for (const boundary of [` ${versions[0]}`, `${versions[0]} `, `\t${versions[0]}`, `${versions[0]}\n`, '   ']) {
    assert.throws(() => migrationVersionsThrough(boundary), /Unknown migration boundary\./);
  }
});

test('explicit empty boundary throws', () => {
  assert.throws(() => migrationVersionsThrough(''), /Unknown migration boundary\./);
});

test('null boundary throws', () => {
  assert.throws(() => migrationVersionsThrough(null), /Unknown migration boundary\./);
});

test('non-string boundaries throw', () => {
  for (const boundary of [42, true, {}, [], Symbol('x')]) {
    assert.throws(() => migrationVersionsThrough(boundary), /Unknown migration boundary\./);
  }
});

test('a returned history array cannot mutate the registered history', () => {
  const returned = migrationVersionsThrough();
  const before = registeredMigrationVersions();
  returned.push('99991231235959');
  returned[0] = '00000000000000';
  assert.deepEqual(registeredMigrationVersions(), before);
  assert.deepEqual(registeredMigrationVersions(), versions);
});
