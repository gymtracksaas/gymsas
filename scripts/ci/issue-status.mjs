#!/usr/bin/env node
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { oneLine, runGh } from './pr-status.mjs';

export const REPOSITORY = 'gymtracksaas/gymsas';
export const IN_PROGRESS = 'status::in-progress';
const IN_REVIEW = 'status::in-review';
export const ACTIVE = new Set([IN_PROGRESS, IN_REVIEW]);

export function branchIssue(branch) {
  const match = /^[a-z]+\/([1-9]\d{0,8})-/.exec(String(branch));
  return match ? Number(match[1]) : null;
}

export async function setStatus(number, labels, status, gh) {
  const path = `repos/${REPOSITORY}/issues/${number}/labels`;
  const stale = labels.filter(label => label !== status && (status ? label.startsWith('status::') : ACTIVE.has(label)));
  if (status && !labels.includes(status)) await gh(['api', '-X', 'POST', path, '-f', `labels[]=${status}`]);
  for (const label of stale) await gh(['api', '-X', 'DELETE', `${path}/${encodeURIComponent(label)}`]);
}

export async function syncIssue({ action, pull_request: pull }, gh) {
  const number = branchIssue(pull.head.ref);
  if (!number || pull.head.repo?.full_name !== REPOSITORY) return 'No issue number in a branch of this repository.';
  if (action === 'closed' && !pull.merged) return `Issue #${number} keeps its status: the pull request closed without a merge.`;
  const [issue, open] = await Promise.all([
    gh(['api', `repos/${REPOSITORY}/issues/${number}`]).then(JSON.parse),
    gh(['pr', 'list', '--repo', REPOSITORY, '--state', 'open', '--limit', '200', '--json', 'number,headRefName']).then(JSON.parse),
  ]);
  if (issue.pull_request) return `#${number} is a pull request, not an issue.`;
  const others = open.filter(item => item.number !== pull.number && branchIssue(item.headRefName) === number);
  if (action === 'closed' && others.length) return `Issue #${number} keeps its status: #${others[0].number} is still open.`;
  const active = pull.draft ? IN_PROGRESS : IN_REVIEW;
  const status = action === 'closed' || issue.state === 'closed' ? null : active;
  await setStatus(number, issue.labels.map(label => label.name), status, gh);
  return `Issue #${number}: ${status ?? 'no active status'}.`;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(await syncIssue(JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH, 'utf8')), runGh));
  } catch (error) {
    console.error(`Issue status was not updated: ${oneLine(error.message)}`);
    process.exitCode = 1;
  }
}
