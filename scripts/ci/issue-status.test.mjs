import test from 'node:test';
import assert from 'node:assert/strict';
import { REPOSITORY, branchIssue, syncIssue } from './issue-status.mjs';

const event = (action, overrides = {}, branch = 'feat/12-example') => ({
  action,
  pull_request: { number: 40, draft: false, merged: false, head: { ref: branch, repo: { full_name: REPOSITORY } }, ...overrides },
});

function fakeGitHub({ labels = ['bug', 'status::in-progress'], state = 'open', open = [] } = {}) {
  const writes = [];
  const gh = async args => {
    if (args[0] === 'pr') return JSON.stringify(open);
    if (args[1] === '-X') {
      writes.push(`${args[2]} ${args[3].split('/labels')[1]}${args[5] ?? ''}`);
      return '';
    }
    return JSON.stringify({ state, labels: labels.map(name => ({ name })) });
  };
  return { gh, writes };
}

test('reads the issue number only from an issue branch', () => {
  assert.equal(branchIssue('feat/781-profile_dialog'), 781);
  for (const branch of ['docs/agent-guide', 'develop', 'dependabot/npm_and_yarn/x-1', 'feat/0-x', 'feat/x/12-y']) assert.equal(branchIssue(branch), null);
});

test('a ready pull request moves the issue to review and a draft moves it back', async () => {
  const ready = fakeGitHub();
  await syncIssue(event('ready_for_review'), ready.gh);
  assert.deepEqual(ready.writes, ['POST labels[]=status::in-review', 'DELETE /status%3A%3Ain-progress']);
  const draft = fakeGitHub({ labels: ['status::in-review'] });
  await syncIssue(event('converted_to_draft', { draft: true }), draft.gh);
  assert.deepEqual(draft.writes, ['POST labels[]=status::in-progress', 'DELETE /status%3A%3Ain-review']);
});

test('a merge clears only the active status', async () => {
  const { gh, writes } = fakeGitHub({ labels: ['status::in-review', 'status::blocked', 'bug'] });
  await syncIssue(event('closed', { merged: true }), gh);
  assert.deepEqual(writes, ['DELETE /status%3A%3Ain-review']);
});

test('a merge keeps the status while another pull request for the issue is open', async () => {
  const { gh, writes } = fakeGitHub({ open: [{ number: 41, headRefName: 'fix/12-second_part' }] });
  await syncIssue(event('closed', { merged: true }), gh);
  assert.deepEqual(writes, []);
});

test('unmerged closes, forks and branches without an issue change nothing', async () => {
  const { gh, writes } = fakeGitHub();
  await syncIssue(event('closed'), gh);
  await syncIssue(event('opened', { head: { ref: 'feat/12-x', repo: { full_name: 'someone/fork' } } }), gh);
  await syncIssue(event('opened', {}, 'docs/no_number'), gh);
  assert.deepEqual(writes, []);
});
