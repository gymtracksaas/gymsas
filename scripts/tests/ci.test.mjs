import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCurrentSource } from '../ci/assert-current-head.mjs';

const branchSha = 'a'.repeat(40);
const mergeSha = 'b'.repeat(40);

test('accepts a current detached MR head and rejects a stale source ref', () => {
  assert.equal(assertCurrentSource({ commitSha: branchSha, sourceSha: branchSha }), branchSha);
  assert.throws(() => assertCurrentSource({ commitSha: branchSha, sourceSha: 'c'.repeat(40) }), /does not match CI_COMMIT_SHA/);
});

test('requires merged-result pipelines to contain the latest fetched source head', () => {
  assert.equal(assertCurrentSource({
    commitSha: mergeSha,
    sourceSha: branchSha,
    expectedSourceSha: branchSha,
    mergedResultSha: mergeSha,
    sourceIsAncestorOfResult: true,
  }), branchSha);
  assert.throws(() => assertCurrentSource({
    commitSha: mergeSha,
    sourceSha: branchSha,
    expectedSourceSha: branchSha,
    mergedResultSha: mergeSha,
  }), /not verified as part/);
});
