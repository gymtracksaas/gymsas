import { appendFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

import { runTrustedProcess } from '../ci/trusted-process.mjs';

const repository = 'gymtracksaas/gymsas';

export function identifyCandidate({ env, git }) {
  const isPullRequest = env.GITHUB_EVENT_NAME === 'pull_request';
  if (isPullRequest && (env.HEAD_REF !== 'develop' || env.HEAD_REPOSITORY !== repository)) {
    throw new Error('Only the develop branch of this repository can be released to main.');
  }
  const [commit, previous, source, ...rest] = git('rev-list', '--parents', '-n', '1', env.GITHUB_SHA).split(' ');
  if (commit !== env.GITHUB_SHA || !previous || !source || rest.length > 0) {
    throw new Error('Release develop with a merge commit, not a squash or a rebase.');
  }
  const known = env.RELEASE_SOURCE || 'origin/develop';
  try {
    git('merge-base', '--is-ancestor', source, known);
  } catch {
    throw new Error(`The released commit ${source} is not on ${known}.`);
  }
  if (git('rev-parse', `${commit}^{tree}`) !== git('rev-parse', `${source}^{tree}`)) {
    throw new Error('main holds changes that develop does not have. Merge main into develop first.');
  }
  return { candidate: commit, previous, source };
}

export function main({ env = process.env, git, log = console.log } = {}) {
  const run = git ?? ((...args) => runTrustedProcess('git', args, { encoding: 'utf8' }).trim());
  const { candidate, previous, source } = identifyCandidate({ env, git: run });
  if (env.GITHUB_OUTPUT) appendFileSync(env.GITHUB_OUTPUT, `previous=${previous}\nsource=${source}\n`);
  const report = `Release candidate ${candidate}: develop ${source} replaces main ${previous}.`;
  log(report);
  if (env.GITHUB_STEP_SUMMARY) appendFileSync(env.GITHUB_STEP_SUMMARY, `${report}\n`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    main();
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
