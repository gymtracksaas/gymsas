import test from 'node:test';
import assert from 'node:assert/strict';
import {
  assertCircleCiEvidence,
  assertIndependentApproval,
  requiredJobsByWorkflow,
  requiredJobsForWorkflow,
} from './circleci-evidence.mjs';

const head = 'a'.repeat(40);
const previousHead = 'b'.repeat(40);
const projectId = 'circleci-project-456';
const pipelineId = 'circleci-pipeline-123';
const featureRef = 'refs/heads/feat/123-example';
const developRef = 'refs/heads/develop';

const pilotJobs = [
  'web-validation',
  'api-unit-validation',
  'api-e2e-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
  'candidate-catalog',
  'validation-gate',
];
const protectedJobs = [
  'web-validation',
  'api-unit-validation',
  'api-e2e-validation',
  'delivery-validation',
  'database-validation',
  'member-browser-validation',
  'validation-gate',
];

function job(name, overrides = {}) {
  return { name, status: 'success', pipelineId, projectId, ...overrides };
}

function evidenceFor(workflow, ref, names) {
  return {
    sha: head,
    ref,
    pipelineId,
    projectId,
    workflow,
    jobs: names.map((name) => job(name)),
  };
}

const pilotExpected = {
  expectedSha: head,
  expectedRef: featureRef,
  expectedPipelineId: pipelineId,
  expectedProjectId: projectId,
  expectedWorkflow: 'pilot-validation',
};
const protectedExpected = {
  expectedSha: head,
  expectedRef: developRef,
  expectedPipelineId: pipelineId,
  expectedProjectId: projectId,
  expectedWorkflow: 'protected-branch-validation',
};
const pilotEvidence = evidenceFor('pilot-validation', featureRef, pilotJobs);
const protectedEvidence = evidenceFor('protected-branch-validation', developRef, protectedJobs);

const sharedJobs = [
  'github-shared-validation', 'api-e2e-validation', 'delivery-validation', 'validation-gate',
];
const sharedEvidence = evidenceFor('develop-shared-validation', developRef, sharedJobs);
const sharedExpected = { ...protectedExpected, expectedWorkflow: 'develop-shared-validation' };

test('develop requires the successful GitHub bridge with the exact shared job set', () => {
  assert.doesNotThrow(() => assertCircleCiEvidence({ ...sharedExpected, evidence: sharedEvidence }));
  for (const jobs of [
    sharedEvidence.jobs.filter(({ name }) => name !== 'github-shared-validation'),
    [...sharedEvidence.jobs, job('member-browser-validation')],
  ]) {
    assert.throws(() => assertCircleCiEvidence({ ...sharedExpected, evidence: { ...sharedEvidence, jobs } }));
  }
});

test('the current workflow-specific job sets are explicit', () => {
  assert.deepEqual(requiredJobsForWorkflow('pilot-validation'), pilotJobs);
  assert.deepEqual(requiredJobsForWorkflow('protected-branch-validation'), protectedJobs);
  assert.deepEqual(Object.keys(requiredJobsByWorkflow).sort(), [
    'develop-shared-validation',
    'pilot-validation',
    'protected-branch-validation',
  ]);
  // Callers receive a copy and cannot mutate the shared contract.
  const copy = requiredJobsForWorkflow('pilot-validation');
  copy.push('injected-job');
  assert.deepEqual(requiredJobsForWorkflow('pilot-validation'), pilotJobs);
  assert.throws(() => requiredJobsForWorkflow('unrelated-workflow'), /Unknown CircleCI workflow/);
});

test('an unknown workflow is rejected', () => {
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    expectedWorkflow: 'unrelated-workflow',
    evidence: { ...pilotEvidence, workflow: 'unrelated-workflow' },
  }), /Unknown CircleCI workflow/);
});

test('correct pilot evidence passes only with the exact split jobs plus gate', () => {
  assert.doesNotThrow(() => assertCircleCiEvidence({ ...pilotExpected, evidence: pilotEvidence }));
});

test('correct protected evidence passes without the candidate catalog', () => {
  assert.doesNotThrow(() => assertCircleCiEvidence({ ...protectedExpected, evidence: protectedEvidence }));
});

test('the superseded application-validation job is an unexpected job', () => {
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: {
      ...pilotEvidence,
      jobs: [...pilotEvidence.jobs, job('application-validation')],
    },
  }), /unexpected job "application-validation"/);
});

test('every required split job is mandatory', () => {
  for (const missing of pilotJobs) {
    assert.throws(() => assertCircleCiEvidence({
      ...pilotExpected,
      evidence: { ...pilotEvidence, jobs: pilotEvidence.jobs.filter((item) => item.name !== missing) },
    }), new RegExp(`missing the required job "${missing}"`));
  }
  for (const missing of protectedJobs) {
    assert.throws(() => assertCircleCiEvidence({
      ...protectedExpected,
      evidence: {
        ...protectedEvidence,
        jobs: protectedEvidence.jobs.filter((item) => item.name !== missing),
      },
    }), new RegExp(`missing the required job "${missing}"`));
  }
});

test('the Member browser job is required, and its evidence cannot be missing, skipped or failed', () => {
  // This is a configuration/evidence check only: it proves the declaration and
  // the contract, not that the browser journey itself is correct.
  for (const [workflow, expected, evidence] of [
    ['pilot-validation', pilotExpected, pilotEvidence],
    ['protected-branch-validation', protectedExpected, protectedEvidence],
  ]) {
    const required = requiredJobsForWorkflow(workflow);
    assert.ok(required.includes('member-browser-validation'),
      `${workflow} must require the Member browser job`);
    assert.doesNotThrow(() => assertCircleCiEvidence({ ...expected, evidence }));

    assert.throws(() => assertCircleCiEvidence({
      ...expected,
      evidence: {
        ...evidence,
        jobs: evidence.jobs.filter((item) => item.name !== 'member-browser-validation'),
      },
    }), /missing the required job "member-browser-validation"/);

    for (const status of ['skipped', 'failed']) {
      assert.throws(() => assertCircleCiEvidence({
        ...expected,
        evidence: {
          ...evidence,
          jobs: evidence.jobs.map((item) => (item.name === 'member-browser-validation'
            ? { ...item, status }
            : item)),
        },
      }), /not successful and terminal/);
    }
  }
});

test('the candidate catalog is pilot-only', () => {
  // Missing from pilot evidence.
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: {
      ...pilotEvidence,
      jobs: pilotEvidence.jobs.filter((item) => item.name !== 'candidate-catalog'),
    },
  }), /missing the required job "candidate-catalog"/);

  // Present in protected evidence is an unexpected job.
  assert.throws(() => assertCircleCiEvidence({
    ...protectedExpected,
    evidence: {
      ...protectedEvidence,
      jobs: [...protectedEvidence.jobs, job('candidate-catalog')],
    },
  }), /unexpected job "candidate-catalog"/);
});

test('failed, canceled, cancelled, skipped, pending and otherwise non-success jobs are rejected', () => {
  for (const status of ['failed', 'canceled', 'cancelled', 'skipped', 'pending', 'not_run', 'error']) {
    for (const name of ['web-validation', 'api-unit-validation', 'api-e2e-validation',
      'delivery-validation', 'database-validation', 'member-browser-validation', 'validation-gate']) {
      assert.throws(() => assertCircleCiEvidence({
        ...pilotExpected,
        evidence: {
          ...pilotEvidence,
          jobs: pilotEvidence.jobs.map((item) => item.name === name ? { ...item, status } : item),
        },
      }), /not successful and terminal/);
    }
  }
});

test('duplicate jobs are rejected', () => {
  for (const name of pilotJobs) {
    assert.throws(() => assertCircleCiEvidence({
      ...pilotExpected,
      evidence: { ...pilotEvidence, jobs: [...pilotEvidence.jobs, job(name)] },
    }), /more than once/);
  }
});

test('incorrect candidate identity is rejected', () => {
  for (const patch of [
    { sha: previousHead },
    { ref: developRef },
    { pipelineId: 'circleci-pipeline-old' },
    { projectId: 'circleci-project-old' },
    { workflow: 'unrelated-workflow' },
  ]) {
    assert.throws(() => assertCircleCiEvidence({
      ...pilotExpected,
      evidence: { ...pilotEvidence, ...patch },
    }));
  }
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: { ...pilotEvidence, sha: previousHead },
  }), /current candidate SHA/);
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: { ...pilotEvidence, ref: developRef },
  }), /current ref/);
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: { ...pilotEvidence, pipelineId: 'circleci-pipeline-old' },
  }), /current pipeline ID/);
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: { ...pilotEvidence, projectId: 'circleci-project-old' },
  }), /current project ID/);
});

test('evidence for a different workflow is rejected even with matching jobs', () => {
  assert.throws(() => assertCircleCiEvidence({
    ...protectedExpected,
    evidence: { ...protectedEvidence, workflow: 'pilot-validation' },
  }), /current workflow/);
});

test('every job must belong to the evidence pipeline and project', () => {
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: {
      ...pilotEvidence,
      jobs: pilotEvidence.jobs.map((item) => item.name === 'database-validation'
        ? { ...item, pipelineId: 'circleci-pipeline-other' }
        : item),
    },
  }), /different pipeline/);
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: {
      ...pilotEvidence,
      jobs: pilotEvidence.jobs.map((item) => item.name === 'database-validation'
        ? { ...item, projectId: 'circleci-project-other' }
        : item),
    },
  }), /different project/);
});

test('invalid and incomplete evidence shapes are rejected', () => {
  const incompleteJobs = [
    {},
    { name: 'web-validation' },
    { name: 'web-validation', status: 'success' },
    { name: 'web-validation', status: 'success', pipelineId },
    { name: 'web-validation', status: 'success', projectId },
  ];
  for (const invalid of [
    null,
    undefined,
    {},
    { ...pilotEvidence, jobs: null },
    { ...pilotEvidence, jobs: 'web-validation' },
    { ...pilotEvidence, jobs: [null] },
    { ...pilotEvidence, jobs: ['web-validation'] },
    { ...pilotEvidence, jobs: incompleteJobs },
  ]) {
    assert.throws(() => assertCircleCiEvidence({ ...pilotExpected, evidence: invalid }));
  }

  // The request itself must name every expected identity, including the project.
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    expectedProjectId: undefined,
    evidence: pilotEvidence,
  }), /request is incomplete/);
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    expectedSha: undefined,
    evidence: pilotEvidence,
  }), /request is incomplete/);
});

test('a request field cannot replace the canonical required job set', () => {
  // The canonical set is derived from the workflow, so a caller-supplied list
  // that happens to match it changes nothing: complete evidence still passes.
  assert.doesNotThrow(() => assertCircleCiEvidence({
    ...pilotExpected,
    requiredJobs: [...pilotJobs],
    evidence: pilotEvidence,
  }));

  // A narrowing request cannot make incomplete evidence acceptable.
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    requiredJobs: [],
    evidence: { ...pilotEvidence, jobs: pilotEvidence.jobs.filter((item) => item.name !== 'database-validation') },
  }), /missing the required job "database-validation"/);

  // A request that tries to redefine the contract is likewise ignored.
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    requiredJobs: ['web-validation', 'web-validation'],
    evidence: { ...pilotEvidence, jobs: [...pilotEvidence.jobs, job('web-validation')] },
  }), /more than once/);
});

test('a green validation-gate alone cannot satisfy the required set', () => {
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: { ...pilotEvidence, jobs: [job('validation-gate')] },
  }), /missing the required job "web-validation"/);

  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    evidence: {
      ...pilotEvidence,
      jobs: [job('validation-gate'), job('web-validation')],
    },
  }), /missing the required job "api-unit-validation"/);

  assert.throws(() => assertCircleCiEvidence({
    ...protectedExpected,
    evidence: { ...protectedEvidence, jobs: [job('validation-gate')] },
  }), /missing the required job "web-validation"/);
});

test('a caller-supplied required job override cannot substitute gate-only evidence', () => {
  // Gate-only evidence with the correct identity: the only thing missing is the
  // rest of the canonical set, so this proves the override is not honoured.
  const pilotGateOnly = { ...pilotEvidence, jobs: [job('validation-gate')] };
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    requiredJobs: ['validation-gate'],
    evidence: pilotGateOnly,
  }), /missing the required job "web-validation"/);

  const protectedGateOnly = { ...protectedEvidence, jobs: [job('validation-gate')] };
  assert.throws(() => assertCircleCiEvidence({
    ...protectedExpected,
    requiredJobs: ['validation-gate'],
    evidence: protectedGateOnly,
  }), /missing the required job "web-validation"/);
});

test('stale evidence cannot be replayed for a new candidate', () => {
  // A previous SHA that once passed is not evidence for the new head.
  assert.throws(() => assertCircleCiEvidence({
    ...pilotExpected,
    expectedSha: head,
    evidence: { ...pilotEvidence, sha: previousHead },
  }), /current candidate SHA/);
});

test('approval must be independently recorded for the exact current head and remain active', () => {
  const approval = { headSha: head, reviewerId: 22, active: true, revoked: false };
  assert.doesNotThrow(() => assertIndependentApproval({ currentHeadSha: head, authorId: 11, approval }));
  for (const patch of [
    { headSha: previousHead },
    { reviewerId: 11 },
    { reviewerId: undefined },
    { reviewerId: null },
    { active: false },
    { active: undefined },
    { revoked: true },
  ]) {
    assert.throws(() => assertIndependentApproval({
      currentHeadSha: head,
      authorId: 11,
      approval: { ...approval, ...patch },
    }));
  }
  for (const invalid of [null, undefined, {}, 'approved']) {
    assert.throws(() => assertIndependentApproval({
      currentHeadSha: head,
      authorId: 11,
      approval: invalid,
    }));
  }
  assert.throws(() => assertIndependentApproval({
    currentHeadSha: '',
    authorId: 11,
    approval,
  }), /missing, stale, revoked/);
  assert.throws(() => assertIndependentApproval({
    currentHeadSha: head,
    authorId: undefined,
    approval,
  }), /missing, stale, revoked/);
});
