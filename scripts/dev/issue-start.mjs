#!/usr/bin/env node
import { existsSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { ACTIVE, IN_PROGRESS, REPOSITORY, branchIssue, setStatus } from '../ci/issue-status.mjs';
import { oneLine, runGh } from '../ci/pr-status.mjs';
import { git as localGit, resolveCommit } from './local-git.mjs';

const [OWNER, NAME] = REPOSITORY.split('/');
const TYPES = ['feat', 'fix', 'perf', 'refactor', 'docs', 'chore'];
const LABEL_TYPES = { bug: 'fix', performance: 'perf', documentation: 'docs', chore: 'chore' };
const SLUG_LIMIT = 40;
const usage = `usage: pnpm issue:start <issue-number> [--type ${TYPES.join('|')}] [--name short_name] [--here] [--another]`;
const QUERY = `query($number: Int!, $branches: String!) { viewer { login } repository(owner: "${OWNER}", name: "${NAME}") {
  issue(number: $number) { title state assignees(first: 20) { nodes { login } } labels(first: 100) { nodes { name } } }
  refs(refPrefix: "refs/heads/", query: $branches, first: 100) { pageInfo { hasNextPage } nodes { name associatedPullRequests(first: 20) { nodes { number state } } } }
} }`;

export function readArgs(argv) {
  const { values, positionals } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { type: { type: 'string' }, name: { type: 'string' }, here: { type: 'boolean' }, another: { type: 'boolean' } },
  });
  const [number, ...rest] = positionals;
  if (rest.length || !/^[1-9]\d{0,8}$/.test(number ?? '')) throw new Error(usage);
  const type = TYPES.find(item => item === values.type);
  if (values.type !== undefined && !type) throw new Error(usage);
  if (values.name && !/^[a-z0-9]+(?:_[a-z0-9]+)*$/.test(values.name)) throw new Error('--name uses lowercase letters, numbers and single underscores.');
  return { number: Number(number), type, name: values.name, here: Boolean(values.here), another: Boolean(values.another) };
}

export function branchName({ number, type, name }, { title, labels }) {
  const kind = type ?? LABEL_TYPES[labels.find(label => Object.hasOwn(LABEL_TYPES, label))] ?? 'feat';
  const words = title.replace(/^\s*\[[^\]]*\]:?/, '').normalize('NFKD').replace(/\p{M}/gu, '').toLowerCase().match(/[a-z0-9]+/g) ?? ['work'];
  let slug = words[0].slice(0, SLUG_LIMIT);
  for (const word of words.slice(1)) {
    if (slug.length + word.length >= SLUG_LIMIT) break;
    slug += `_${word}`;
  }
  return `${kind}/${number}-${name ?? slug}`;
}

export async function readIssue(number, gh) {
  const { data } = JSON.parse(await gh(['api', 'graphql', '-F', `number=${number}`, '-f', `branches=${number}-`, '-f', `query=${QUERY}`]));
  const { issue, refs } = data.repository;
  if (!issue) throw new Error(`Issue #${number} was not found.`);
  if (refs.pageInfo.hasNextPage) throw new Error(`Too many branches match #${number} to check them all.`);
  return {
    me: data.viewer.login,
    title: issue.title,
    open: issue.state === 'OPEN',
    assignees: issue.assignees.nodes.map(user => user.login),
    labels: issue.labels.nodes.map(label => label.name),
    branches: refs.nodes.filter(ref => branchIssue(ref.name) === number)
      .map(ref => ({ name: ref.name, pulls: ref.associatedPullRequests.nodes })),
  };
}

export function conflict(issue, { another }) {
  if (!issue.open) return 'the issue is closed';
  const others = issue.assignees.filter(login => login !== issue.me);
  if (others.length) return `it is assigned to ${others.join(', ')}`;
  if (issue.labels.includes('status::blocked')) return 'it is marked status::blocked';
  const active = issue.labels.find(label => ACTIVE.has(label));
  if (active && !issue.assignees.includes(issue.me)) return `it is marked ${active} but nobody is assigned; ask who has it, then set status::ready`;
  if (another) return null;
  for (const { name, pulls } of issue.branches) {
    const open = pulls.find(pull => pull.state === 'OPEN');
    if (open) return `pull request #${open.number} is open from ${name}`;
    if (!pulls.length) return `branch ${name} exists without a pull request`;
  }
  return null;
}

const BRANCH_NAME = /^(?:feat|fix|perf|refactor|docs|chore)\/[1-9]\d{0,8}-[a-z0-9]+(?:_[a-z0-9]+)*$/;

export function fetchedBranchName(cwd, git, branch) {
  if (!BRANCH_NAME.test(branch)) throw new Error('Expected a generated issue branch name.');
  const prefix = 'refs/remotes/origin/';
  const refs = git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin/']).split('\n').map(ref => ref.trim());
  const fetched = refs.find(ref => ref === `${prefix}${branch}`)?.slice(prefix.length);
  if (!fetched || !BRANCH_NAME.test(fetched)) throw new Error(`origin/${branch} was not fetched.`);
  return fetched;
}

function worktreePath(cwd, git, fetched) {
  const commonDir = git(cwd, ['rev-parse', '--path-format=absolute', '--git-common-dir']).trim();
  const main = dirname(resolve(commonDir));
  return join(dirname(main), `${basename(main)}-worktrees`, fetched.slice(fetched.indexOf('/') + 1));
}

function planCheckout({ here, branch, cwd, git }) {
  const url = git(cwd, ['remote', 'get-url', 'origin']).trim().replace(/\.git$/, '');
  if (!url.endsWith(`github.com/${REPOSITORY}`) && !url.endsWith(`github.com:${REPOSITORY}`)) throw new Error(`origin is not ${REPOSITORY}.`);
  const [gitDir, commonDir] = git(cwd, ['rev-parse', '--path-format=absolute', '--git-dir', '--git-common-dir']).trim().split('\n');
  const localBranches = git(cwd, ['for-each-ref', '--format=%(refname)', 'refs/heads/']).split('\n').map(ref => ref.trim());
  if (localBranches.includes(`refs/heads/${branch}`)) throw new Error(`A local branch named ${branch} already exists. Use --name.`);
  if (here) {
    if (resolve(gitDir) === resolve(commonDir)) throw new Error('--here needs a separate worktree, not the main checkout.');
    if (git(cwd, ['status', '--porcelain']).trim()) throw new Error('--here needs a worktree without uncommitted changes.');
    return git(cwd, ['rev-parse', '--show-toplevel']).trim();
  }
  const main = dirname(resolve(commonDir));
  const path = join(dirname(main), `${basename(main)}-worktrees`, branch.slice(branch.indexOf('/') + 1));
  if (existsSync(path)) throw new Error(`${path} already exists.`);
  return path;
}

async function claim(number, issue, gh) {
  if (issue.assignees.includes(issue.me)) return () => {};
  const assign = method => gh(['api', '-X', method, `repos/${REPOSITORY}/issues/${number}/assignees`, '-f', `assignees[]=${issue.me}`]);
  await assign('POST');
  const { assignees } = await readIssue(number, gh);
  if (assignees.includes(issue.me) && assignees.length === 1) return () => assign('DELETE');
  await assign('DELETE');
  throw new Error(`#${number} was claimed at the same time by ${assignees.filter(login => login !== issue.me).join(', ') || 'nobody visible'}. Your claim was removed.`);
}

async function createBranch(branch, sha, release, gh) {
  try {
    await gh(['api', '-X', 'POST', `repos/${REPOSITORY}/git/refs`, '-f', `ref=refs/heads/${branch}`, '-f', `sha=${sha}`]);
  } catch (error) {
    if (/already exists/i.test(error.message)) throw new Error(`${branch} was just created by another session. Pick another issue.`);
    await release();
    throw error;
  }
}

export async function start(argv, { gh = runGh, git = localGit, resolveSha = resolveCommit, cwd = process.cwd() } = {}) {
  const options = readArgs(argv);
  const { number, here } = options;
  const issue = await readIssue(number, gh);
  const reason = conflict(issue, options);
  if (reason) throw new Error(`#${number} is not free: ${reason}.`);
  const branch = branchName(options, issue);
  if (issue.branches.some(({ name }) => name === branch)) throw new Error(`${branch} already exists on GitHub. Use --name.`);
  const path = planCheckout({ here, branch, cwd, git });
  git(cwd, ['fetch', '--quiet', 'origin', '+refs/heads/develop:refs/remotes/origin/develop']);
  const sha = resolveSha(cwd, 'refs/remotes/origin/develop');
  const release = await claim(number, issue, gh);
  await createBranch(branch, sha, release, gh);
  await setStatus(number, issue.labels, IN_PROGRESS, gh);
  git(cwd, ['fetch', '--quiet', 'origin', '+refs/heads/*:refs/remotes/origin/*']);
  const fetched = fetchedBranchName(cwd, git, branch);
  git(cwd, here
    ? ['switch', '--quiet', '--track', '-c', fetched, `origin/${fetched}`]
    : ['worktree', 'add', '--quiet', '--track', '-b', fetched, worktreePath(cwd, git, fetched), `origin/${fetched}`]);
  return [
    `#${number} ${oneLine(issue.title)}`,
    `claimed by ${issue.me}, ${IN_PROGRESS}`,
    `branch   ${branch} at ${sha}`,
    `worktree ${path}`,
    'next     install dependencies there if you need them, then push the first commit and open a draft pull request into develop',
  ].join('\n');
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await start(process.argv.slice(2)));
  } catch (error) {
    console.error(`issue:start stopped: ${oneLine(error.message, 400)}`);
    process.exitCode = 1;
  }
}
