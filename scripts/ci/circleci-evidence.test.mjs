import test from 'node:test';
import assert from 'node:assert/strict';
import { assertCircleCiEvidence, assertIndependentApproval } from './circleci-evidence.mjs';

const head = 'a'.repeat(40);
const evidence = {
  sha: head,
  ref: 'refs/merge-requests/64/head',
  pipelineId: 'circleci-pipeline-123',
  workflow: 'pilot-validation',
  jobs: [
    { name: 'application-validation', status: 'success' },
    { name: 'database-validation', status: 'success' },
  ],
};
const expected = {
  expectedSha: head,
  expectedRef: 'refs/merge-requests/64/head',
  expectedPipelineId: 'circleci-pipeline-123',
  expectedWorkflow: 'pilot-validation',
};

test('CircleCI evidence must bind both successful jobs to the exact MR candidate', () => {
  assert.doesNotThrow(() => assertCircleCiEvidence({ ...expected, evidence }));
  for (const patch of [
    { sha: 'b'.repeat(40) },
    { ref: 'chore/45-developer_platform_readiness_and_quality_gates' },
    { pipelineId: 'circleci-pipeline-old' },
    { workflow: 'unrelated-workflow' },
    { jobs: [{ name: 'application-validation', status: 'success' }] },
    { jobs: [...evidence.jobs, evidence.jobs[0]] },
    { jobs: [{ ...evidence.jobs[0], status: 'canceled' }, evidence.jobs[1]] },
    { jobs: [{ ...evidence.jobs[0], status: 'pending' }, evidence.jobs[1]] },
    { jobs: [{ ...evidence.jobs[0], status: 'failed' }, evidence.jobs[1]] },
  ]) {
    assert.throws(() => assertCircleCiEvidence({ ...expected, evidence: { ...evidence, ...patch } }));
  }
});

test('approval must be independently recorded for the exact current head and remain active', () => {
  const approval = { headSha: head, reviewerId: 22, active: true, revoked: false };
  assert.doesNotThrow(() => assertIndependentApproval({ currentHeadSha: head, authorId: 11, approval }));
  for (const patch of [
    { headSha: 'b'.repeat(40) },
    { reviewerId: 11 },
    { active: false },
    { revoked: true },
  ]) {
    assert.throws(() => assertIndependentApproval({
      currentHeadSha: head,
      authorId: 11,
      approval: { ...approval, ...patch },
    }));
  }
});
