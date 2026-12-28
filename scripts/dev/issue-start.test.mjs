import test from 'node:test';
import assert from 'node:assert/strict';
import { branchName, fetchedBranchName, readArgs, start } from './issue-start.mjs';

const SHA = 'a'.repeat(40);

function fakeGitHub({ state = 'OPEN', assignees = [], labels = ['bug', 'status::ready'], branches = [], rival, refError } = {}) {
  const writes = [];
  const assigned = [...assignees];
  const gh = async args => {
    if (args[1] === 'graphql') {
      return JSON.stringify({ data: { viewer: { login: 'me' }, repository: {
        issue: { title: '[UI] Écran: show the member photo', state, assignees: { nodes: assigned.map(login => ({ login })) }, labels: { nodes: labels.map(name => ({ name })) } },
        refs: { pageInfo: { hasNextPage: false }, nodes: branches.map(([name, ...pulls]) => ({ name, associatedPullRequests: { nodes: pulls } })) },
      } } });
    }
    const [, , method, path, , value = ''] = args;
    writes.push(`${method} ${path.split('/').slice(3).join('/')} ${value}`.trim());
    if (path.endsWith('/assignees')) {
      if (method === 'POST') assigned.push('me', ...(rival ? [rival] : []));
      else assigned.splice(assigned.indexOf('me'), 1);
    }
    if (path.endsWith('/git/refs') && refError) throw new Error(refError);
    return '{}';
  };
  return { gh, writes, assigned };
}

function fakeGit({ linked = false, dirty = '', url = 'https://github.com/gymtracksaas/gymsas.git' } = {}) {
  const calls = [];
  const git = (_cwd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'remote') return `${url}\n`;
    if (args[0] === 'for-each-ref' && args.at(-1) === 'refs/remotes/origin/') return 'refs/remotes/origin/develop\nrefs/remotes/origin/fix/12-ecran_show_the_member_photo\n';
    if (args.includes('--git-common-dir') && !args.includes('--git-dir')) return '/work/gym/.git\n';
    if (args.includes('--git-dir')) return `/work/gym/.git${linked ? '/worktrees/x' : ''}\n/work/gym/.git\n`;
    if (args.includes('--show-toplevel')) return '/elsewhere/x\n';
    return args[0] === 'status' ? dirty : '';
  };
  return { git, calls };
}

const run = (argv, github, local = fakeGit()) => start(argv, { gh: github.gh, git: local.git, resolveSha: () => SHA, cwd: '/work/gym' });

test('claims a free issue and opens a separate worktree from develop', async () => {
  const github = fakeGitHub();
  const local = fakeGit();
  const output = await run(['12'], github, local);
  assert.deepEqual(github.writes, [
    'POST issues/12/assignees assignees[]=me',
    'POST git/refs ref=refs/heads/fix/12-ecran_show_the_member_photo',
    'POST issues/12/labels labels[]=status::in-progress',
    'DELETE issues/12/labels/status%3A%3Aready',
  ]);
  assert.equal(local.calls.at(-1), 'worktree add --quiet --track -b fix/12-ecran_show_the_member_photo /work/gym-worktrees/12-ecran_show_the_member_photo origin/fix/12-ecran_show_the_member_photo');
  assert.match(output, /claimed by me/);
});

test('stops without a write when the issue is not free', async () => {
  const cases = [
    [{ state: 'CLOSED' }, /closed/],
    [{ assignees: ['friend'] }, /assigned to friend/],
    [{ assignees: ['me', 'friend'] }, /assigned to friend/],
    [{ labels: ['status::blocked'] }, /blocked/],
    [{ labels: ['status::in-progress'] }, /nobody is assigned/],
    [{ labels: ['status::in-review'] }, /nobody is assigned/],
    [{ branches: [['feat/12-photo', { number: 9, state: 'OPEN' }]] }, /#9 is open/],
    [{ branches: [['feat/12-photo']] }, /without a pull request/],
  ];
  for (const [setup, message] of cases) {
    const github = fakeGitHub(setup);
    await assert.rejects(run(['12'], github), message);
    assert.deepEqual(github.writes, []);
  }
});

test('finished branches and longer issue numbers do not block', async () => {
  const github = fakeGitHub({ branches: [['feat/12-old', { number: 9, state: 'MERGED' }], ['feat/112-other']] });
  await run(['12'], github);
  assert.equal(github.writes.length, 4);
});

test('another part never overrides another person', async () => {
  const branches = [['feat/12-photo', { number: 9, state: 'OPEN' }]];
  await run(['12', '--another'], fakeGitHub({ assignees: ['me'], branches }));
  await assert.rejects(run(['12', '--another'], fakeGitHub({ assignees: ['friend'], branches })), /assigned to friend/);
});

test('withdraws when another person claims at the same time', async () => {
  const github = fakeGitHub({ rival: 'friend' });
  await assert.rejects(run(['12'], github), /same time by friend/);
  assert.deepEqual(github.assigned, ['friend']);
  assert.ok(!github.writes.some(write => write.includes('git/refs')));
});

test('a second session of the same account stops at the branch and keeps the claim', async () => {
  const github = fakeGitHub({ refError: 'Reference already exists' });
  await assert.rejects(run(['12'], github), /another session/);
  assert.deepEqual(github.assigned, ['me']);
  const failed = fakeGitHub({ refError: 'server error' });
  await assert.rejects(run(['12'], failed), /server error/);
  assert.deepEqual(failed.assigned, []);
});

test('--here reuses only a clean linked worktree', async () => {
  const local = fakeGit({ linked: true });
  await run(['12', '--here'], fakeGitHub(), local);
  assert.match(local.calls.at(-1), /^switch --quiet --track -c fix\/12-/);
  for (const [setup, message] of [[{}, /main checkout/], [{ linked: true, dirty: ' M x\n' }, /uncommitted/], [{ url: 'https://github.com/a/b' }, /origin is not/]]) {
    const github = fakeGitHub();
    await assert.rejects(run(['12', '--here'], github, fakeGit(setup)), message);
    assert.deepEqual(github.writes, []);
  }
});

test('validates arguments and builds short branch names', () => {
  for (const argv of [[], ['0'], ['1', '2'], ['1;id'], ['12', '--type', 'x'], ['12', '--type', ''], ['12', '--name', '../x']]) assert.throws(() => readArgs(argv));
  assert.equal(branchName({ number: 7, name: 'part_two', type: 'perf' }, { title: 'x', labels: [] }), 'perf/7-part_two');
  assert.equal(branchName({ number: 7 }, { title: '[Task]: ', labels: ['chore'] }), 'chore/7-work');
  assert.ok(branchName({ number: 7 }, { title: 'long '.repeat(40), labels: [] }).length < 50);
});

test('branch names passed to Git come from the fetched ref listing', () => {
  const listing = 'refs/remotes/origin/develop\nrefs/remotes/origin/fix/12-ecran_show_the_member_photo\n';
  const calls = [];
  const git = (_cwd, args) => { calls.push(args); return listing; };
  assert.equal(fetchedBranchName('/work/gym', git, 'fix/12-ecran_show_the_member_photo'), 'fix/12-ecran_show_the_member_photo');
  assert.deepEqual(calls, [['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/']]);
  assert.throws(() => fetchedBranchName('/work/gym', git, 'feat/12-missing'), /was not fetched/);
  for (const bad of ['--upload-pack=touch', '-c', 'fix/12-a b', 'other/12-x', '']) {
    assert.throws(() => fetchedBranchName('/work/gym', git, bad), /generated issue branch name/);
  }
});

test('a local branch with the same name stops before any write', async () => {
  const github = fakeGitHub();
  const calls = [];
  const base = fakeGit();
  const git = (cwd, args) => {
    calls.push(args.join(' '));
    if (args[0] === 'for-each-ref' && args.at(-1) === 'refs/heads/') return 'refs/heads/develop\nrefs/heads/fix/12-ecran_show_the_member_photo\n';
    return base.git(cwd, args);
  };
  await assert.rejects(start(['12'], { gh: github.gh, git, resolveSha: () => SHA, cwd: '/work/gym' }), /already exists/);
  assert.deepEqual(github.writes, []);
  assert.ok(!calls.some(call => call.startsWith('branch ')));
});
