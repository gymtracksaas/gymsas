import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { runTrustedProcess } from './trusted-process.mjs';

export function assertCurrentHead({ commitSha, headSha }) {
  if (!/^[0-9a-f]{40}$/i.test(commitSha ?? '')) {
    throw new Error('CI_COMMIT_SHA must be a full Git commit SHA.');
  }

  if (commitSha !== headSha) {
    throw new Error(`Checked-out commit ${headSha} does not match CI_COMMIT_SHA.`);
  }

  return commitSha;
}

export function assertCurrentSource({
  commitSha,
  sourceSha,
  expectedSourceSha,
  mergedResultSha,
  sourceIsAncestorOfResult = false,
}) {
  if (!/^[0-9a-f]{40}$/i.test(sourceSha ?? '')) {
    throw new Error('The current source branch head must be a full Git commit SHA.');
  }

  if (expectedSourceSha && expectedSourceSha !== sourceSha) {
    throw new Error('The fetched source branch head does not match GitLab merge request metadata.');
  }

  if (mergedResultSha) {
    if (!/^[0-9a-f]{40}$/i.test(mergedResultSha) || mergedResultSha !== commitSha) {
      throw new Error('The checked-out merge result does not match CI_COMMIT_SHA.');
    }
    if (!sourceIsAncestorOfResult) {
      throw new Error('The fetched source head is not verified as part of the checked-out merge result.');
    }
    return sourceSha;
  }

  return assertCurrentHead({ commitSha, headSha: sourceSha });
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  try {
    const commitSha = process.env.CI_COMMIT_SHA;
    const checkedOutSha = runTrustedProcess('git', ['rev-parse', 'HEAD'], { encoding: 'utf8' }).trim();
    assertCurrentHead({ commitSha, headSha: checkedOutSha });

    if (process.env.CI_PIPELINE_SOURCE === 'merge_request_event') {
      if (process.env.CI_MERGE_REQUEST_SOURCE_PROJECT_ID !== process.env.CI_PROJECT_ID) {
        throw new Error('Current-head validation supports same-project merge requests only.');
      }
      const branch = process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
      if (!branch) throw new Error('CI_MERGE_REQUEST_SOURCE_BRANCH_NAME is required.');
      runTrustedProcess('git', ['check-ref-format', `refs/heads/${branch}`], { stdio: 'inherit' });
      runTrustedProcess('git', ['fetch', '--no-tags', 'origin', `refs/heads/${branch}`], { stdio: 'inherit' });
      const sourceSha = runTrustedProcess('git', ['rev-parse', 'FETCH_HEAD'], { encoding: 'utf8' }).trim();
      const hasMergedResultMetadata = Boolean(process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA);
      if (hasMergedResultMetadata) {
        runTrustedProcess('git', ['merge-base', '--is-ancestor', sourceSha, commitSha]);
      }
      assertCurrentSource({
        commitSha,
        sourceSha,
        expectedSourceSha: process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_SHA,
        mergedResultSha: hasMergedResultMetadata ? commitSha : undefined,
        sourceIsAncestorOfResult: hasMergedResultMetadata,
      });
    } else if (['main','develop'].includes(process.env.CI_COMMIT_BRANCH)) {
      runTrustedProcess('git', ['fetch', '--no-tags', 'origin', `refs/heads/${process.env.CI_COMMIT_BRANCH}`], { stdio: 'inherit' });
      const mainSha = runTrustedProcess('git', ['rev-parse', 'FETCH_HEAD'], { encoding: 'utf8' }).trim();
      assertCurrentHead({ commitSha, headSha: mainSha });
    }

    process.stdout.write(`Validating current commit ${commitSha}.\n`);
  } catch (error) {
    process.stderr.write(`${error.message}\n`);
    process.exitCode = 1;
  }
}
