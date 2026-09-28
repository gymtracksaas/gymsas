import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCurrentHead, assertCurrentSource } from '../ci/assert-current-head.mjs';

test('MR validation refuses a checkout that is not the pipeline commit', () => {
  const sha = 'a'.repeat(40);
  assert.equal(assertCurrentHead({ commitSha: sha, headSha: sha }), sha);
  assert.throws(() => assertCurrentHead({ commitSha: sha, headSha: 'b'.repeat(40) }), /does not match/);
  assert.throws(() => assertCurrentHead({ commitSha: 'short', headSha: sha }), /full Git commit SHA/);
});

test('MR validation requires the fetched latest source head or a pinned merge result', () => {
  const sourceSha = 'a'.repeat(40);
  assert.equal(assertCurrentSource({ commitSha: sourceSha, sourceSha }), sourceSha);
  assert.throws(() => assertCurrentSource({ commitSha: sourceSha, sourceSha: 'b'.repeat(40) }), /does not match/);
  assert.throws(() => assertCurrentSource({ commitSha: 'c'.repeat(40), sourceSha, expectedSourceSha: 'b'.repeat(40), mergedResultSha: 'c'.repeat(40) }), /metadata/);
  assert.equal(assertCurrentSource({
    commitSha: 'c'.repeat(40),
    sourceSha,
    mergedResultSha: 'c'.repeat(40),
    sourceIsAncestorOfResult: true,
  }), sourceSha);
});
