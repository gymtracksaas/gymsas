import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { parseReleasePayload, releasePayloadDigest } from './release-contract.mjs';
import {
  validateCiEvidence,
  validateReleaseAgreements,
  validateReviewEvidence,
} from './evidence-contract.mjs';
import { requiredJobsForWorkflow } from '../ci/circleci-evidence.mjs';
import {
  createLifecycleState,
  transitionLifecycle,
  validateLifecycleState,
} from './lifecycle-contract.mjs';
import { validateHelperInput } from './helper-input-contract.mjs';
import { runTrustedProcess } from '../ci/trusted-process.mjs';

// Offline composition tests for the shared trust boundaries of the final
// delivery plan (sections 4, 5 and 7; issues #5, #6, #7). These tests join
// only already-merged pure contracts: the sealed release payload, CI /
// review / release evidence, the lifecycle state machine, the helper-input
// contract, and the trusted subprocess entry point. They perform no network
// access, no database work, no service-setting change and no hosted write.
// Fixture identities are synthetic test data only and never constitute
// authority. No new delivery route is enabled by these tests.

const payloadPath = new URL(
  './fixtures/release-contract/release-payload-v1.valid.json',
  import.meta.url,
);
const helperInputPath = new URL(
  './fixtures/helper-input-contract/valid-helper-input.json',
  import.meta.url,
);
const sealedPayload = parseReleasePayload(readFileSync(payloadPath, 'utf8'));
const sealedDigest = releasePayloadDigest(sealedPayload);
const otherDigest = 'f'.repeat(64);
const otherSha = 'd'.repeat(40);

const POLICY = {
  schemaVersion: 1,
  policyVersion: 'shared-trust-fixture-2026-11-09',
  reviewerIds: [101, 102],
  releaserIds: [201, 202, 203],
  reconcilerIds: [301],
  botIds: [555],
};

function ciEvidence(evidenceSha, expectedSha = evidenceSha) {
  const pipelineId = 'pipeline-shared-trust';
  const instanceId = 'instance-shared-trust';
  return {
    evidence: {
      schemaVersion: 1,
      projectId: 'project-fixture',
      ref: 'refs/heads/develop',
      appSha: evidenceSha,
      pipelineId,
      workflow: 'protected-branch-validation',
      workflowInstanceId: instanceId,
      configDigest: 'b'.repeat(64),
      jobSetVersion: 'shared-trust-jobset-1',
      jobs: requiredJobsForWorkflow('protected-branch-validation').map((name) => ({
        name,
        serviceId: `svc-${name}`,
        status: 'success',
        pipelineId,
        workflowInstanceId: instanceId,
        projectId: 'project-fixture',
      })),
      supersededRuns: null,
      startedAtUtc: '2026-11-09T09:00:00Z',
      relatedRunsComplete: true,
      paginationComplete: true,
      observedAtUtc: '2026-11-09T10:00:00Z',
      sourceApiRef: 'shared-trust fixture pipeline',
    },
    expected: {
      appSha: expectedSha,
      ref: 'refs/heads/develop',
      pipelineId,
      projectId: 'project-fixture',
      workflow: 'protected-branch-validation',
      jobSetVersion: 'shared-trust-jobset-1',
      configDigest: 'b'.repeat(64),
    },
  };
}

function reviewEvidence(subjectSha) {
  return {
    schemaVersion: 1,
    mrId: 12,
    subjectSha,
    nativeApproval: { reviewerId: 101, active: true, observedHeadSha: subjectSha },
    notes: [
      { noteId: 1, authorId: 101, body: `review-approve ${subjectSha}`, createdAtUtc: '2026-11-09T09:00:00Z', edited: false, bot: false },
    ],
    discussions: [],
    paginationComplete: true,
    priorObserved: { complete: true, approvals: [], revocations: [] },
    observedAtUtc: '2026-11-09T09:30:00Z',
    sourceApiRef: 'shared-trust fixture MR !12',
  };
}

function releaseEvidence(digest) {
  return {
    schemaVersion: 1,
    releaseMrId: 77,
    digest,
    notes: [201, 202, 203].map((authorId, index) => ({
      noteId: index + 1,
      authorId,
      body: `release-approve ${digest}`,
      createdAtUtc: '2026-11-09T09:00:00Z',
      edited: false,
      bot: false,
    })),
    paginationComplete: true,
    priorObserved: { complete: true, approvals: [], revocations: [] },
    observedAtUtc: '2026-11-09T09:30:00Z',
    sourceApiRef: 'shared-trust fixture release MR !77',
  };
}

test('sealed digest computed from the payload authorizes exactly the release agreements for that digest', () => {
  const expected = { digest: sealedDigest, authorId: 404, releaseMrId: 77 };
  assert.doesNotThrow(() => validateReleaseAgreements({
    policy: POLICY,
    expected,
    evidence: releaseEvidence(sealedDigest),
  }));
  // Agreements for any other sealed input must not authorize this digest.
  const changed = JSON.parse(JSON.stringify(sealedPayload));
  changed.catalogDigest = '5'.repeat(64);
  const changedDigest = releasePayloadDigest(changed);
  assert.notEqual(changedDigest, sealedDigest);
  assert.throws(() => validateReleaseAgreements({
    policy: POLICY,
    expected,
    evidence: releaseEvidence(changedDigest),
  }), /does not match the expected value/);
  assert.throws(() => validateReleaseAgreements({
    policy: POLICY,
    expected: { ...expected, digest: changedDigest },
    evidence: releaseEvidence(sealedDigest),
  }), /does not match the expected value/);
});

test('golden SHAs serve as the shared candidate identity for CI and review evidence', () => {
  assert.doesNotThrow(() => validateCiEvidence(ciEvidence(sealedPayload.appSha)));
  assert.throws(
    () => validateCiEvidence(ciEvidence(otherSha, sealedPayload.appSha)),
    /does not match the expected value/,
  );
  const reviewExpected = { subjectSha: sealedPayload.appSha, authorId: 404, mrId: 12 };
  assert.doesNotThrow(() => validateReviewEvidence({
    policy: POLICY,
    expected: reviewExpected,
    evidence: reviewEvidence(sealedPayload.appSha),
  }));
  assert.throws(() => validateReviewEvidence({
    policy: POLICY,
    expected: reviewExpected,
    evidence: reviewEvidence(otherSha),
  }), /does not match the expected value/);
});

let attemptSequence = 0;
function prodReleaseAttempt(payloadDigest) {
  attemptSequence += 1;
  return {
    id: `attempt-shared-${attemptSequence}`,
    target: 'prod',
    kind: 'prod-release',
    ownerId: sealedPayload.ownerId,
    runId: `run-shared-${attemptSequence}`,
    expectedPreviousTuple: null,
    payloadDigest,
    phase: 'reserved',
    intendedOperations: [],
    observedResults: [],
    nomination: null,
  };
}

test('lifecycle and helper input carry the same sealed digest, owner and target', () => {
  const state = createLifecycleState();
  const reserved = transitionLifecycle(state, {
    type: 'reserve',
    actorId: sealedPayload.ownerId,
    attempt: prodReleaseAttempt(sealedDigest),
    receipt: { digest: 'e'.repeat(64), serviceId: 'shared-trust-receipt' },
  });
  assert.doesNotThrow(() => validateLifecycleState(reserved));
  assert.deepEqual(JSON.parse(JSON.stringify(reserved)), reserved);

  assert.throws(() => transitionLifecycle(state, {
    type: 'reserve',
    actorId: sealedPayload.ownerId,
    attempt: prodReleaseAttempt('not-a-hex-digest'),
    receipt: { digest: 'e'.repeat(64), serviceId: 'shared-trust-receipt' },
  }), /Invalid digest/);
  assert.throws(() => transitionLifecycle(state, {
    type: 'reserve',
    actorId: sealedPayload.ownerId,
    attempt: { ...prodReleaseAttempt(sealedDigest), target: 'dev' },
    receipt: { digest: 'e'.repeat(64), serviceId: 'shared-trust-receipt' },
  }), /PROD operation on DEV/);

  const helperInput = JSON.parse(readFileSync(helperInputPath, 'utf8'));
  helperInput.attempt.payloadDigest = sealedDigest;
  assert.ok(Object.isFrozen(validateHelperInput(helperInput)));
  const broken = JSON.parse(JSON.stringify(helperInput));
  broken.attempt.payloadDigest = 'not-a-hex-digest';
  assert.throws(() => validateHelperInput(broken), /Invalid digest/);
});

test('trusted entry accepts only allowlisted program names and pathless node execution', () => {
  for (const program of [
    '/usr/bin/git',
    'git.exe',
    '../bin/git',
    './git',
    ' git',
    'git ',
    'GIT',
    '',
    null,
    undefined,
    42,
  ]) {
    assert.throws(() => runTrustedProcess(program, []), /Unapproved executable/, String(program));
  }
  // Inherited Object.prototype names resolve to truthy non-string members,
  // so the entry fails closed with a TypeError rather than the unapproved
  // error; either way no unapproved program is executed.
  for (const program of ['constructor', 'toString', 'hasOwnProperty', '__proto__']) {
    assert.throws(() => runTrustedProcess(program, []), Error, program);
  }
  assert.match(runTrustedProcess('node', ['--version'], { encoding: 'utf8' }), /^v\d+\.\d+\.\d+/);
});

test('trusted entry never interprets shell syntax inside arguments', (t) => {
  const dir = mkdtempSync(join(tmpdir(), 'shared-trust-shell-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const marker = join(dir, 'injected-by-shell');
  assert.throws(
    () => runTrustedProcess('git', [`--version;touch ${marker}`], { encoding: 'utf8' }),
    /Command failed/,
  );
  assert.equal(existsSync(marker), false);
});
