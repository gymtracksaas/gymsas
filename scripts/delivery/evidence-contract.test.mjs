import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  evidenceNoteContentHash,
  validateEvidencePolicy,
  validateCiEvidence,
  validateReviewEvidence,
  validateReleaseAgreements,
} from './evidence-contract.mjs';
import { requiredJobsForWorkflow } from '../ci/circleci-evidence.mjs';

// Synthetic fixture identities only; they are test data and never verified
// owner identities. Author 404, reviewer 101, releasers 201-203, bot 555.
const APP_SHA = 'a'.repeat(40);
const OTHER_SHA = 'd'.repeat(40);
const CONFIG_DIGEST = 'b'.repeat(64);
const SEALED_DIGEST = 'c'.repeat(64);
const OTHER_DIGEST = 'e'.repeat(64);

const POLICY = {
  schemaVersion: 1,
  policyVersion: 'owner-fixture-2026-11-09-1',
  reviewerIds: [101, 102],
  releaserIds: [201, 202, 203],
  reconcilerIds: [301],
  botIds: [555],
};

function ciEvidence(workflow, pipelineId, instanceId, jobsOverride, supersededRuns = null) {
  const jobs = (jobsOverride ?? requiredJobsForWorkflow(workflow)).map((name) => ({
    name,
    serviceId: `svc-fixture-${name}`,
    status: 'success',
    pipelineId,
    workflowInstanceId: instanceId,
    projectId: 'project-fixture',
  }));
  return {
    schemaVersion: 1,
    projectId: 'project-fixture',
    ref: workflow === 'pilot-validation' ? 'refs/heads/main' : 'refs/heads/develop',
    appSha: APP_SHA,
    pipelineId,
    workflow,
    workflowInstanceId: instanceId,
    configDigest: CONFIG_DIGEST,
    jobSetVersion: 'owner-fixture-jobset-1',
    jobs,
    supersededRuns,
    startedAtUtc: '2026-11-09T09:00:00Z',
    relatedRunsComplete: true,
    paginationComplete: true,
    observedAtUtc: '2026-11-09T10:00:00Z',
    sourceApiRef: `circleci fixture ${pipelineId}`,
  };
}

function ciExpected(workflow, pipelineId) {
  return {
    appSha: APP_SHA,
    ref: workflow === 'pilot-validation' ? 'refs/heads/main' : 'refs/heads/develop',
    pipelineId,
    projectId: 'project-fixture',
    workflow,
    jobSetVersion: 'owner-fixture-jobset-1',
    configDigest: CONFIG_DIGEST,
  };
}

function reviewNote(noteId, authorId, body, { edited = false, bot = false, createdAtUtc = '2026-11-09T09:00:00Z' } = {}) {
  return { noteId, authorId, body, createdAtUtc, edited, bot };
}

function reviewEvidence({ notes = [], discussions = [], priorObserved, nativeApproval = null } = {}) {
  return {
    schemaVersion: 1,
    mrId: 12,
    subjectSha: APP_SHA,
    nativeApproval: nativeApproval ?? { reviewerId: 101, active: true, observedHeadSha: APP_SHA },
    notes,
    discussions,
    paginationComplete: true,
    priorObserved: priorObserved === undefined ? { complete: true, approvals: [], revocations: [] } : priorObserved,
    observedAtUtc: '2026-11-09T09:30:00Z',
    sourceApiRef: 'gitlab fixture MR !12',
  };
}

function releaseEvidence({ notes = [], priorObserved } = {}) {
  return {
    schemaVersion: 1,
    releaseMrId: 77,
    digest: SEALED_DIGEST,
    notes,
    paginationComplete: true,
    priorObserved: priorObserved === undefined ? { complete: true, approvals: [], revocations: [] } : priorObserved,
    observedAtUtc: '2026-11-09T12:30:00Z',
    sourceApiRef: 'gitlab fixture release MR !77',
  };
}

function releaseExpected() {
  return { digest: SEALED_DIGEST, authorId: 404, releaseMrId: 77 };
}

function reviewExpected() {
  return { subjectSha: APP_SHA, authorId: 404, mrId: 12 };
}

// ---------- fixture-driven matrix ----------

const fixturesDir = join(fileURLToPath(new URL('./fixtures/evidence-contract/', import.meta.url)));

function readFixtures(dir) {
  const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) => a.name.localeCompare(b.name));
  const files = [];
  for (const entry of entries) {
    const full = join(dir, entry.name);
    if (entry.isDirectory()) files.push(...readFixtures(full));
    else if (entry.name.endsWith('.json')) files.push(full);
  }
  return files;
}

const fixtureCases = readFixtures(fixturesDir).map((path) => ({
  path,
  fixture: JSON.parse(readFileSync(path, 'utf8')),
}));

const runners = {
  policy: (input) => validateEvidencePolicy(input),
  ci: (input) => validateCiEvidence(input),
  review: (input) => validateReviewEvidence(input),
  release: (input) => validateReleaseAgreements(input),
};

for (const { fixture } of fixtureCases) {
  test(`fixture ${fixture.id}: ${fixture.description}`, () => {
    const run = runners[fixture.kind];
    assert.ok(run, `unknown fixture kind ${fixture.kind}`);
    if (fixture.expected.accepted) {
      const value = run(fixture.input);
      assert.ok(value && typeof value === 'object', 'accepted fixture must return a normalized value');
      assert.equal(Object.isFrozen(value), true, 'normalized value must be frozen');
    } else {
      assert.throws(() => run(fixture.input), (error) => {
        assert.equal(error.code, 'EVIDENCE_DENIED');
        if (fixture.expected.messageIncludes) {
          assert.ok(error.message.includes(fixture.expected.messageIncludes), `expected ${JSON.stringify(fixture.expected.messageIncludes)} in ${JSON.stringify(error.message)}`);
        }
        return true;
      });
    }
  });
}

test('canonical job sets come from circleci-evidence; fixtures match them exactly', () => {
  assert.deepEqual(requiredJobsForWorkflow('pilot-validation'), [
    'web-validation',
    'api-unit-validation',
    'api-e2e-validation',
    'delivery-validation',
    'database-validation',
    'member-browser-validation',
    'candidate-catalog',
    'validation-gate',
  ]);
  assert.deepEqual(requiredJobsForWorkflow('protected-branch-validation'), [
    'web-validation',
    'api-unit-validation',
    'api-e2e-validation',
    'delivery-validation',
    'database-validation',
    'member-browser-validation',
    'validation-gate',
  ]);
  // The CI fixtures reuse those sets rather than inventing job names, and
  // the contract accepts exactly the canonical sets while denying candidate
  // subsets, supersets, duplicates, and foreign associations.
  for (const workflow of ['pilot-validation', 'protected-branch-validation']) {
    const result = validateCiEvidence({
      evidence: ciEvidence(workflow, 'pipeline-reuse', 'instance-reuse'),
      expected: ciExpected(workflow, 'pipeline-reuse'),
    });
    assert.equal(result.jobs.length, requiredJobsForWorkflow(workflow).length);
    assert.throws(
      () => validateCiEvidence({
        evidence: ciEvidence(workflow, 'pipeline-reuse', 'instance-reuse', ['validation-gate']),
        expected: ciExpected(workflow, 'pipeline-reuse'),
      }),
      /missing required job/,
    );
  }
});

// ---------- policy adversarial cases ----------

test('policy rejects unknown versions, unknown fields, and ambiguous ID types', () => {
  assert.throws(() => validateEvidencePolicy({ ...POLICY, schemaVersion: 2 }), /unsupported schemaVersion/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, schemaVersion: '1' }), /unsupported schemaVersion/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, schemaVersion: 1.5 }), /unsupported schemaVersion/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, extra: true }), /unknown field/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [101.5] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [Number.MAX_SAFE_INTEGER + 1] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [NaN] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [true] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [0] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [-5] }), /positive safe integer/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [] }), /at least 1/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, releaserIds: [201, 202] }), /at least 3/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, reviewerIds: [101, 101] }), /duplicate/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, botIds: undefined }), /must be an array/);
  assert.throws(() => validateEvidencePolicy(null), /plain object/);
  assert.throws(() => validateEvidencePolicy([POLICY]), /plain object/);
  assert.throws(() => validateEvidencePolicy({ ...POLICY, policyVersion: '' }), /policyVersion/);
  // Explicit null botIds is the declared "no bots claimed" form.
  assert.deepEqual(validateEvidencePolicy({ ...POLICY, botIds: null }).botIds, null);
});

test('policy accepts a frozen normalized copy and never mutates the input', () => {
  const input = { ...POLICY, reviewerIds: [101, 102] };
  const result = validateEvidencePolicy(input);
  assert.notEqual(result, input);
  assert.deepEqual(result.reviewerIds, [101, 102]);
  assert.equal(Object.isFrozen(result), true);
  assert.deepEqual(input.reviewerIds, [101, 102]);
});

// ---------- CI adversarial cases ----------

test('CI rejects unknown versions/fields, wrong identities, and malformed values', () => {
  const evidence = ciEvidence('protected-branch-validation', 'pipeline-x', 'instance-x');
  const expected = ciExpected('protected-branch-validation', 'pipeline-x');
  assert.doesNotThrow(() => validateCiEvidence({ evidence, expected }));
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, schemaVersion: 2 }, expected }), /unsupported schemaVersion/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, surprise: 1 }, expected }), /unknown field/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, ref: 'refs/heads/other' }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, projectId: 'other' }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, pipelineId: 'other' }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, jobSetVersion: 'other' }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, configDigest: OTHER_DIGEST }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, appSha: APP_SHA.toUpperCase() }, expected }), /lowercase hex/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, observedAtUtc: 'yesterday' }, expected }), /UTC timestamp/);
  assert.throws(() => validateCiEvidence({ evidence: { ...evidence, jobs: [] }, expected }), /missing required job/);
  assert.throws(() => validateCiEvidence({ evidence, expected: { ...expected, workflow: 'unknown-workflow' } }), /Unknown CircleCI workflow/);
  assert.throws(() => validateCiEvidence({ evidence, expected: { ...expected, appSha: 'junk' } }), /lowercase hex/);
  assert.throws(() => validateCiEvidence({ evidence: null, expected }), /plain object/);
  assert.throws(() => validateCiEvidence({ expected }), /plain object/);
});

test('CI rejects non-success jobs, duplicate jobs, and wrong job associations', () => {
  const expected = ciExpected('protected-branch-validation', 'pipeline-x');
  const base = ciEvidence('protected-branch-validation', 'pipeline-x', 'instance-x');
  for (const status of ['failed', 'skipped', 'in-flight', 'unknown', 'canceled', 'SUCCESS', '']) {
    const jobs = base.jobs.map((job) => (job.name === 'web-validation' ? { ...job, status } : job));
    assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs }, expected }), /not terminal success/);
  }
  const duplicated = [...base.jobs, base.jobs[0]];
  assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs: duplicated }, expected }), /repeats job/);
  const mixedPipeline = base.jobs.map((job) => (job.name === 'web-validation' ? { ...job, pipelineId: 'other-pipeline' } : job));
  assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs: mixedPipeline }, expected }), /does not match the expected value/);
  const mixedInstance = base.jobs.map((job) => (job.name === 'web-validation' ? { ...job, workflowInstanceId: 'other-instance' } : job));
  assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs: mixedInstance }, expected }), /does not match the expected value/);
  const mixedProject = base.jobs.map((job) => (job.name === 'web-validation' ? { ...job, projectId: 'other-project' } : job));
  assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs: mixedProject }, expected }), /does not match the expected value/);
  const candidateDefined = [...base.jobs, { name: 'candidate-defined-job', serviceId: 'svc-x', status: 'success', pipelineId: 'pipeline-x', workflowInstanceId: 'instance-x', projectId: 'project-fixture' }];
  assert.throws(() => validateCiEvidence({ evidence: { ...base, jobs: candidateDefined }, expected }), /not in the approved canonical job set/);
});

test('CI superseding runs must be terminal or explicitly superseded by the selected success', () => {
  const expected = ciExpected('protected-branch-validation', 'pipeline-x');
  const base = ciEvidence('protected-branch-validation', 'pipeline-x', 'instance-x');
  const run = (fields) => ({ workflowInstanceId: 'instance-old', pipelineId: 'pipeline-old', appSha: APP_SHA, status: 'failed', supersededBy: null, startedAtUtc: '2026-11-09T08:00:00Z', ...fields });
  // Failed/unknown/in-flight without supersede denies; with supersede accepts.
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run()] }, expected }), /failed without being explicitly superseded/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ status: 'unknown' })] }, expected }), /unknown/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ status: 'in-flight' })] }, expected }), /in-flight/);
  assert.doesNotThrow(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ supersededBy: 'instance-x' })] }, expected }));
  // Terminal-success runs are accepted even unsuperseded.
  assert.doesNotThrow(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ status: 'success' })] }, expected }));
  // A different supersede target, a self-reference, a wrong candidate, and
  // unknown statuses all deny.
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ supersededBy: 'instance-other' })] }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ workflowInstanceId: 'instance-x' })] }, expected }), /must not list the selected/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ appSha: OTHER_SHA })] }, expected }), /does not match the expected value/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: [run({ status: 'running' })] }, expected }), /unknown status/);
  assert.throws(() => validateCiEvidence({ evidence: { ...base, supersededRuns: 'none' }, expected }), /must be an array or explicit null/);
});

// ---------- review adversarial cases ----------

test('review ignores bot, unauthorized, exact-body, and stale-subject notes', () => {
  const expected = reviewExpected();
  // Unlisted human approving only: no valid approval.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: [reviewNote(1, 999, `review-approve ${APP_SHA}`)] }) }),
    /no valid configured reviewer approval/,
  );
  // Bot-classified only: never satisfies a human slot.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: [reviewNote(1, 555, `review-approve ${APP_SHA}`, { bot: true })] }) }),
    /no valid configured reviewer approval/,
  );
  // Bulked whitespace or extra text is not an exact approval body.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: [reviewNote(1, 101, ` review-approve ${APP_SHA} `)] }) }),
    /no valid configured reviewer approval/,
  );
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: [reviewNote(1, 101, `review-approve ${APP_SHA} thanks`)] }) }),
    /no valid configured reviewer approval/,
  );
  // Approval for a different SHA does not authorize this subject.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: [reviewNote(1, 101, `review-approve ${OTHER_SHA}`)] }) }),
    /no valid configured reviewer approval/,
  );
  // Duplicate note IDs are ambiguous and deny outright.
  assert.throws(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(1, 101, `review-approve ${APP_SHA}`), reviewNote(1, 102, `review-approve ${APP_SHA}`)],
      }),
    }),
    /repeats note ID/,
  );
});

test('review requires exact native approval, complete history, and known pagination', () => {
  const expected = reviewExpected();
  const approve = [reviewNote(1, 101, `review-approve ${APP_SHA}`)];
  assert.doesNotThrow(() => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve }) }));
  // Inactive or revoked native approval denies.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve, nativeApproval: { reviewerId: 101, active: false, observedHeadSha: APP_SHA } }) }),
    /must be active/,
  );
  // Native approval observed on an older head cannot be inherited.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve, nativeApproval: { reviewerId: 101, active: true, observedHeadSha: OTHER_SHA } }) }),
    /does not match the expected value/,
  );
  // Native reviewer must be configured and distinct from the author.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve, nativeApproval: { reviewerId: 999, active: true, observedHeadSha: APP_SHA } }) }),
    /not in the configured owner allowlist/,
  );
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve, nativeApproval: { reviewerId: 404, active: true, observedHeadSha: APP_SHA } }) }),
    /MR author/,
  );
  // Unknown observation history (null or incomplete) denies permission.
  const withoutHistory = reviewEvidence({ notes: approve });
  delete withoutHistory.priorObserved;
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: { ...withoutHistory, priorObserved: null } }),
    /unknown observation history/,
  );
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: reviewEvidence({ notes: approve, priorObserved: { complete: false, approvals: [], revocations: [] } }) }),
    /unknown observation history/,
  );
  // Incomplete pagination denies.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected, evidence: { ...reviewEvidence({ notes: approve }), paginationComplete: false } }),
    /paginationComplete/,
  );
  // Wrong MR binds the notes to the wrong MR.
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence: { ...reviewEvidence({ notes: approve }), mrId: 13 } }),
    /does not match the expected value/,
  );
  // A malformed policy denies even for otherwise valid review evidence.
  assert.throws(
    () => validateReviewEvidence({ policy: { ...POLICY, reviewerIds: ['101'] }, expected, evidence: reviewEvidence({ notes: approve }) }),
    /positive safe integer/,
  );
});

test('review barriers: edited/deleted prior approvals and revocations require a fresh newer approval', () => {
  const expected = reviewExpected();
  // Prior approval 10 was edited; an older approval 5 cannot fall back.
  const editedPrior = {
    complete: true,
    approvals: [{ noteId: 10, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: 'b'.repeat(64) }],
    revocations: [],
  };
  assert.throws(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(5, 101, `review-approve ${APP_SHA}`), reviewNote(10, 101, `review-approve ${APP_SHA}`, { edited: true })],
        priorObserved: editedPrior,
      }),
    }),
    /no valid configured reviewer approval/,
  );
  // A fresh approval newer than the barrier does authorize.
  assert.doesNotThrow(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(11, 101, `review-approve ${APP_SHA}`)],
        priorObserved: editedPrior,
      }),
    }),
  );
  // A previously observed revocation without a newer approval denies.
  const revokedPrior = {
    complete: true,
    approvals: [],
    revocations: [{ noteId: 10, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: 'b'.repeat(64) }],
  };
  assert.throws(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(5, 101, `review-approve ${APP_SHA}`)],
        priorObserved: revokedPrior,
      }),
    }),
    /no valid configured reviewer approval/,
  );
  assert.doesNotThrow(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(11, 101, `review-approve ${APP_SHA}`)],
        priorObserved: revokedPrior,
      }),
    }),
  );
  // A current revocation is the latest action and denies without fallback.
  assert.throws(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(1, 101, `review-approve ${APP_SHA}`), reviewNote(2, 101, `review-revoke ${APP_SHA}`)],
      }),
    }),
    /no valid configured reviewer approval/,
  );
});

test('review latest action is ordered by server note ID, not array order', () => {
  const expected = reviewExpected();
  // Array order shuffled: approve (9) is newer than revoke (2).
  assert.doesNotThrow(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(9, 101, `review-approve ${APP_SHA}`), reviewNote(2, 101, `review-revoke ${APP_SHA}`), reviewNote(1, 101, `review-approve ${APP_SHA}`)],
      }),
    }),
  );
  // Revoke (9) newer than approve (2) denies.
  assert.throws(
    () => validateReviewEvidence({
      policy: POLICY,
      expected,
      evidence: reviewEvidence({
        notes: [reviewNote(2, 101, `review-approve ${APP_SHA}`), reviewNote(9, 101, `review-revoke ${APP_SHA}`)],
      }),
    }),
    /no valid configured reviewer approval/,
  );
});

// ---------- release adversarial cases ----------

test('release requires three distinct configured humans; bots and unlisted users do not count', () => {
  const expected = releaseExpected();
  const approvals = (ids, startNoteId = 1) => ids.map((id, i) => reviewNote(startNoteId + i, id, `release-approve ${SEALED_DIGEST}`));
  assert.doesNotThrow(() => validateReleaseAgreements({ policy: POLICY, expected, evidence: releaseEvidence({ notes: approvals([201, 202, 203]) }) }));
  // Bot and unlisted approvers never substitute for a configured human slot.
  for (const forbidden of [555, 404, 999]) {
    assert.throws(
      () => validateReleaseAgreements({
        policy: POLICY,
        expected,
        evidence: releaseEvidence({ notes: approvals([201, 202, forbidden]) }),
      }),
      /three distinct configured developers/,
    );
  }
  // Exact-body strictness: whitespace-padded or extra-text approvals do not count.
  assert.throws(
    () => validateReleaseAgreements({
      policy: POLICY,
      expected,
      evidence: releaseEvidence({
        notes: [...approvals([201, 202]), reviewNote(3, 203, `release-approve ${SEALED_DIGEST}\n`)],
      }),
    }),
    /three distinct configured developers/,
  );
  // Uppercase or wrong-subject digests never count.
  assert.throws(
    () => validateReleaseAgreements({
      policy: POLICY,
      expected,
      evidence: releaseEvidence({
        notes: approvals([201, 202, 203]).map((note) => ({ ...note, body: `release-approve ${OTHER_DIGEST}` })),
      }),
    }),
    /three distinct configured developers/,
  );
});

test('release barriers: revocations, edits, deletions, history, and pagination deny without fresh approvals', () => {
  const expected = releaseExpected();
  const approvals = (startNoteId = 11) => [201, 202, 203].map((id, i) => reviewNote(startNoteId + i, id, `release-approve ${SEALED_DIGEST}`));
  // Prior revocation at note 10 blocks approvals at older note IDs.
  const revokedPrior = { complete: true, approvals: [], revocations: [{ noteId: 10, authorId: 201, subject: SEALED_DIGEST, mrId: 77, contentHash: 'b'.repeat(64) }] };
  assert.throws(
    () => validateReleaseAgreements({
      policy: POLICY,
      expected,
      evidence: releaseEvidence({
        notes: [201, 202, 203].map((id, i) => reviewNote(5 + i, id, `release-approve ${SEALED_DIGEST}`)),
        priorObserved: revokedPrior,
      }),
    }),
    /three distinct configured developers/,
  );
  // Fresh approvals newer than the revocation barrier authorize.
  assert.doesNotThrow(
    () => validateReleaseAgreements({ policy: POLICY, expected, evidence: releaseEvidence({ notes: approvals(), priorObserved: revokedPrior }) }),
  );
  // An edited approval is not a fresh approval.
  const editedNotes = approvals().map((note, i) => (i === 0 ? { ...note, edited: true } : note));
  assert.throws(
    () => validateReleaseAgreements({ policy: POLICY, expected, evidence: releaseEvidence({ notes: editedNotes }) }),
    /three distinct configured developers/,
  );
  // Unknown history and incomplete pagination deny.
  assert.throws(
    () => validateReleaseAgreements({ policy: POLICY, expected, evidence: releaseEvidence({ notes: approvals(), priorObserved: null }) }),
    /unknown observation history/,
  );
  assert.throws(
    () => validateReleaseAgreements({ policy: POLICY, expected, evidence: { ...releaseEvidence({ notes: approvals() }), paginationComplete: false } }),
    /paginationComplete/,
  );
  // Cross-MR replay: notes observed on a different release MR deny.
  assert.throws(
    () => validateReleaseAgreements({ policy: POLICY, expected, evidence: { ...releaseEvidence({ notes: approvals() }), releaseMrId: 78 } }),
    /does not match the expected value/,
  );
  // Latest action per user controls: a post-approval revocation removes that developer.
  assert.throws(
    () => validateReleaseAgreements({
      policy: POLICY,
      expected,
      evidence: releaseEvidence({
        notes: [...approvals(), reviewNote(20, 201, `release-revoke ${SEALED_DIGEST}`)],
      }),
    }),
    /three distinct configured developers/,
  );
});

test('all validators reject non-object, wrong-version, and unknown-field inputs', () => {
  assert.throws(() => validateCiEvidence(), /plain object/);
  assert.throws(() => validateReviewEvidence(), /plain object/);
  assert.throws(() => validateReleaseAgreements(), /plain object/);
  assert.throws(
    () => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence: { ...reviewEvidence({ notes: [reviewNote(1, 101, `review-approve ${APP_SHA}`)] }), schemaVersion: '1' } }),
    /unsupported schemaVersion/,
  );
  assert.throws(
    () => validateReleaseAgreements({ policy: POLICY, expected: releaseExpected(), evidence: { ...releaseEvidence({ notes: [201, 202, 203].map((id, i) => reviewNote(i + 1, id, `release-approve ${SEALED_DIGEST}`)) }), extra: 1 } }),
    /unknown field/,
  );
});


test('native approval and exact-SHA note must belong to the same reviewer', () => {
  const evidence = reviewEvidence({notes: [reviewNote(10, 102, `review-approve ${APP_SHA}`)]});
  assert.throws(() => validateReviewEvidence({evidence, policy: POLICY, expected: reviewExpected()}), /Native reviewer must also/);
  evidence.notes.push(reviewNote(11, 101, `review-approve ${APP_SHA}`));
  assert.doesNotThrow(() => validateReviewEvidence({evidence, policy: POLICY, expected: reviewExpected()}));
});

test('release author may be one of three configured developers; MR review stays independent', () => {
  const notes = [201, 202, 203].map((authorId, index) => reviewNote(index + 1, authorId, `release-approve ${SEALED_DIGEST}`));
  assert.doesNotThrow(() => validateReleaseAgreements({ policy: POLICY, expected: { ...releaseExpected(), authorId: 201 }, evidence: releaseEvidence({ notes }) }));
});
test('persisted content hash and identity prevent fallback after silent content changes', () => {
  const original = reviewNote(10, 101, `review-approve ${APP_SHA}`);
  const prior = { noteId: 10, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: evidenceNoteContentHash(original) };
  const old = reviewNote(9, 101, `review-approve ${APP_SHA}`);
  const changed = { ...original, body: 'now unrelated text', edited: false };
  const evidence = reviewEvidence({ notes: [old, changed], priorObserved: { complete: true, approvals: [prior], revocations: [] } });
  assert.throws(() => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence }), /no valid/);
  evidence.notes.push(reviewNote(11, 101, `review-approve ${APP_SHA}`));
  assert.doesNotThrow(() => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence }));
  evidence.priorObserved.approvals[0].mrId = 13;
  assert.throws(() => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence }), /different subject/);
});
test('invalidation barriers apply to each user and subject rather than other reviewers', () => {
  const evidence = reviewEvidence({ notes: [reviewNote(3, 101, `review-approve ${APP_SHA}`)], priorObserved: { complete: true, approvals: [], revocations: [{ noteId: 10, authorId: 102, subject: APP_SHA, mrId: 12, contentHash: 'b'.repeat(64) }] } });
  assert.doesNotThrow(() => validateReviewEvidence({ policy: POLICY, expected: reviewExpected(), evidence }));
});
test('older green execution cannot supersede newer or ambiguously ordered failing execution', () => {
  const expected = ciExpected('pilot-validation', 'pipeline-x');
  for (const startedAtUtc of ['2026-11-09T09:00:00Z', '2026-11-09T09:30:00Z']) {
    const evidence = ciEvidence('pilot-validation', 'pipeline-x', 'instance-x', undefined, [{ workflowInstanceId: 'newer', pipelineId: 'pipeline-new', appSha: APP_SHA, status: 'in-flight', supersededBy: 'instance-x', startedAtUtc }]);
    assert.throws(() => validateCiEvidence({ evidence, expected }), /newer or ambiguously/);
  }
  const evidence = ciEvidence('pilot-validation', 'pipeline-x', 'instance-x'); evidence.relatedRunsComplete = false;
  assert.throws(() => validateCiEvidence({ evidence, expected }), /enumeration/);
});
