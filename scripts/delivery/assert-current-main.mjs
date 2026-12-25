import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTrustedProcess } from '../ci/trusted-process.mjs';
import { assertCurrentMain } from './guards.mjs';

export function currentRemoteMain() {
  runTrustedProcess('git', ['fetch', '--no-tags', 'origin', 'main:refs/remotes/origin/main'], {
    stdio: 'inherit',
  });
  return runTrustedProcess('git', ['rev-parse', 'refs/remotes/origin/main'], { encoding: 'utf8' }).trim();
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const result = assertCurrentMain({
      branchName: process.env.CI_COMMIT_BRANCH,
      commitSha: process.env.CI_COMMIT_SHA,
      mainSha: currentRemoteMain(),
    });
    process.stdout.write(`Current main delivery SHA verified: ${result.commitSha}.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
