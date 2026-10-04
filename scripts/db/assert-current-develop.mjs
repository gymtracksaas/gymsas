import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertCurrentHead } from '../ci/assert-current-head.mjs';

export function assertCurrentDevelop({ branchName, commitSha, checkedOutSha, developSha }) {
  if (branchName !== 'develop') {
    throw new Error('DEV migrations require the develop integration branch.');
  }
  assertCurrentHead({ commitSha, headSha: checkedOutSha });
  assertCurrentHead({ commitSha, headSha: developSha });
  return commitSha;
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    // Fetch the fixed source branch; do not trust a cached tracking ref.
    runTrustedProcess('git', ['fetch', '--no-tags', 'origin', 'refs/heads/develop'], { stdio: 'inherit' });
    const readSha = ref => runTrustedProcess('git', ['rev-parse', '--verify', ref], { encoding: 'utf8' }).trim();
    const sha = assertCurrentDevelop({
      branchName: process.env.CI_COMMIT_BRANCH,
      commitSha: process.env.CI_COMMIT_SHA,
      checkedOutSha: readSha('HEAD'),
      developSha: readSha('FETCH_HEAD'),
    });
    process.stdout.write(`Current develop migration SHA verified: ${sha}.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
