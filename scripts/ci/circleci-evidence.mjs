// Workflow-specific job sets. A workflow's required set is part of the
// evidence contract; a job with `requires` does not prove that the underlying
// validation jobs ran. Keep these explicit and unfiltered.
export const requiredJobsByWorkflow = Object.freeze({
  'pilot-validation': Object.freeze([
    'web-validation',
    'api-unit-validation',
    'api-e2e-validation',
    'delivery-validation',
    'database-validation',
    'member-browser-validation',
    'candidate-catalog',
    'validation-gate',
  ]),
  'shared-validation-pilot': Object.freeze([
    'github-shared-validation',
    'api-e2e-validation',
    'delivery-validation',
    'candidate-catalog',
    'validation-gate',
  ]),
  'protected-branch-validation': Object.freeze([
    'web-validation',
    'api-unit-validation',
    'api-e2e-validation',
    'delivery-validation',
    'database-validation',
    'member-browser-validation',
    'validation-gate',
  ]),
});

function nonEmptyString(value) {
  return typeof value === 'string' && value.length > 0;
}

function assertExpectedIdentity({ expectedSha, expectedRef, expectedPipelineId, expectedProjectId, expectedWorkflow }) {
  const missing = [
    ['expectedSha', expectedSha],
    ['expectedRef', expectedRef],
    ['expectedPipelineId', expectedPipelineId],
    ['expectedProjectId', expectedProjectId],
    ['expectedWorkflow', expectedWorkflow],
  ].filter(([, value]) => !nonEmptyString(value)).map(([name]) => name);
  if (missing.length > 0) {
    throw new Error(`CircleCI evidence request is incomplete: ${missing.join(', ')}.`);
  }
  if (!Object.hasOwn(requiredJobsByWorkflow, expectedWorkflow)) {
    throw new Error(`Unknown CircleCI workflow "${expectedWorkflow}"; no required job set is defined.`);
  }
}

// Internal validation of the canonical set. Callers cannot supply or replace it:
// the required jobs always come from requiredJobsForWorkflow(expectedWorkflow).
function normalizeRequiredJobs(requiredJobs) {
  if (!Array.isArray(requiredJobs) || requiredJobs.length === 0) {
    throw new Error('CircleCI evidence requires a non-empty canonical job set.');
  }
  const seen = new Set();
  for (const name of requiredJobs) {
    if (!nonEmptyString(name)) {
      throw new Error('CircleCI evidence required job names must be non-empty strings.');
    }
    if (seen.has(name)) {
      throw new Error(`CircleCI evidence canonical job set contains "${name}" more than once.`);
    }
    seen.add(name);
  }
  return seen;
}

export function requiredJobsForWorkflow(workflow) {
  if (!Object.hasOwn(requiredJobsByWorkflow, workflow)) {
    throw new Error(`Unknown CircleCI workflow "${workflow}"; no required job set is defined.`);
  }
  return [...requiredJobsByWorkflow[workflow]];
}

export function assertCircleCiEvidence({
  expectedSha,
  expectedRef,
  expectedPipelineId,
  expectedProjectId,
  expectedWorkflow,
  evidence,
} = {}) {
  assertExpectedIdentity({
    expectedSha,
    expectedRef,
    expectedPipelineId,
    expectedProjectId,
    expectedWorkflow,
  });
  const required = normalizeRequiredJobs(requiredJobsForWorkflow(expectedWorkflow));

  if (!evidence || typeof evidence !== 'object' || Array.isArray(evidence)) {
    throw new Error('CircleCI evidence is missing or not an object.');
  }
  if (!nonEmptyString(evidence.sha) || evidence.sha !== expectedSha) {
    throw new Error('CircleCI evidence does not match the current candidate SHA.');
  }
  if (!nonEmptyString(evidence.ref) || evidence.ref !== expectedRef) {
    throw new Error('CircleCI evidence does not match the current ref.');
  }
  if (!nonEmptyString(evidence.pipelineId) || evidence.pipelineId !== expectedPipelineId) {
    throw new Error('CircleCI evidence does not match the current pipeline ID.');
  }
  if (!nonEmptyString(evidence.projectId) || evidence.projectId !== expectedProjectId) {
    throw new Error('CircleCI evidence does not match the current project ID.');
  }
  if (!nonEmptyString(evidence.workflow) || evidence.workflow !== expectedWorkflow) {
    throw new Error('CircleCI evidence does not match the current workflow.');
  }

  const jobs = evidence.jobs;
  if (!Array.isArray(jobs) || jobs.length === 0) {
    throw new Error('CircleCI evidence must include a non-empty jobs array.');
  }

  const names = new Set();
  for (const job of jobs) {
    if (!job || typeof job !== 'object' || Array.isArray(job)) {
      throw new Error('CircleCI evidence contains an invalid job entry.');
    }
    if (!nonEmptyString(job.name) || !nonEmptyString(job.status) ||
        !nonEmptyString(job.pipelineId) || !nonEmptyString(job.projectId)) {
      throw new Error('CircleCI evidence contains a job without name, status, pipelineId or projectId.');
    }
    if (!required.has(job.name)) {
      throw new Error(`CircleCI evidence contains an unexpected job "${job.name}".`);
    }
    if (names.has(job.name)) {
      throw new Error(`CircleCI evidence contains job "${job.name}" more than once.`);
    }
    names.add(job.name);
    if (job.pipelineId !== evidence.pipelineId) {
      throw new Error(`CircleCI job "${job.name}" belongs to a different pipeline.`);
    }
    if (job.projectId !== evidence.projectId) {
      throw new Error(`CircleCI job "${job.name}" belongs to a different project.`);
    }
    if (job.status !== 'success') {
      throw new Error(`CircleCI job "${job.name}" is not successful and terminal (${job.status}).`);
    }
  }

  for (const name of required) {
    if (!names.has(name)) {
      throw new Error(`CircleCI evidence is missing the required job "${name}".`);
    }
  }
}

export function assertIndependentApproval({ currentHeadSha, authorId, approval }) {
  if (!nonEmptyString(currentHeadSha) || authorId === undefined || authorId === null ||
      !approval || typeof approval !== 'object' ||
      approval.headSha !== currentHeadSha ||
      approval.reviewerId === undefined || approval.reviewerId === null ||
      approval.reviewerId === authorId ||
      approval.active !== true || approval.revoked === true) {
    throw new Error('Independent approval is missing, stale, revoked, or not bound to the current head.');
  }
}
