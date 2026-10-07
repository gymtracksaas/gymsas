const requiredJobs = ['application-validation', 'database-validation'];

export function assertCircleCiEvidence({
  expectedSha,
  expectedRef,
  expectedPipelineId,
  expectedWorkflow,
  evidence,
}) {
  if (!evidence || evidence.sha !== expectedSha || evidence.ref !== expectedRef ||
      evidence.pipelineId !== expectedPipelineId || evidence.workflow !== expectedWorkflow) {
    throw new Error('CircleCI evidence does not match the current MR candidate.');
  }

  const jobs = evidence.jobs;
  if (!Array.isArray(jobs) || jobs.length !== requiredJobs.length ||
      requiredJobs.some((name) => jobs.filter((job) => job.name === name).length !== 1)) {
    throw new Error('CircleCI evidence must contain each required validation job exactly once.');
  }
  if (jobs.some((job) => job.status !== 'success')) {
    throw new Error('CircleCI validation is not successful and terminal for every required job.');
  }
}

export function assertIndependentApproval({ currentHeadSha, authorId, approval }) {
  if (!approval || approval.headSha !== currentHeadSha || approval.reviewerId === authorId ||
      approval.active !== true || approval.revoked === true) {
    throw new Error('Independent approval is missing, stale, revoked, or not bound to the current head.');
  }
}
