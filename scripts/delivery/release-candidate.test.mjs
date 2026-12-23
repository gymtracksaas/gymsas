import test from 'node:test';
import assert from 'node:assert/strict';

import { identifyCandidate } from './release-candidate.mjs';

const [commit, previous, source] = ['a', 'b', 'c'].map((letter) => letter.repeat(40));

function identify({ env = {}, parents = [previous, source], ancestor = true, sourceTree = 'tree' } = {}) {
  return identifyCandidate({
    env: { GITHUB_EVENT_NAME: 'push', GITHUB_SHA: commit, ...env },
    git: (command, ...args) => {
      if (command === 'rev-list') return [commit, ...parents].join(' ');
      if (command === 'merge-base') {
        assert.deepEqual(args, ['--is-ancestor', source, 'origin/develop']);
        if (!ancestor) throw new Error('exit 1');
        return '';
      }
      return args[0] === `${source}^{tree}` ? sourceTree : 'tree';
    },
  });
}

test('a release is a merge of develop that leaves main identical to develop', () => {
  assert.deepEqual(identify(), { candidate: commit, previous, source });
  const pull = { GITHUB_EVENT_NAME: 'pull_request', HEAD_REF: 'develop', HEAD_REPOSITORY: 'gymtracksaas/gymsas' };
  assert.deepEqual(identify({ env: pull }), { candidate: commit, previous, source });
  assert.throws(() => identify({ env: { ...pull, HEAD_REF: 'fix/1-hotfix' } }), /Only the develop branch/);
  assert.throws(() => identify({ env: { ...pull, HEAD_REPOSITORY: 'someone/gymsas' } }), /Only the develop branch/);
});

test('a squash, an unknown source or main-only content is refused', () => {
  assert.throws(() => identify({ parents: [previous] }), /merge commit/);
  assert.throws(() => identify({ parents: [previous, source, commit] }), /merge commit/);
  assert.throws(() => identify({ ancestor: false }), /is not on origin\/develop/);
  assert.throws(() => identify({ sourceTree: 'other' }), /Merge main into develop first/);
});
