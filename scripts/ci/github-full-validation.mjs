import { verify } from 'node:crypto';
import { assertFullJobs, assertValidationRun } from './github-shared-validation.mjs';

const projectId = 86933795;
const workflowRepository = 'EGA-BUILDS/gymtrack-ci-cd';
const smokeProjects = new Map([
  ['api', { file: 'authorization.spec.ts', minimum: 31 }],
  ['chromium-desktop', { file: 'authentication.spec.ts', minimum: 16 }],
  ['chromium-mobile', { file: 'authentication.spec.ts', minimum: 16 }],
]);

function assertInventory(observed, expected) {
  if (!Array.isArray(expected) || expected.length === 0 ||
      expected.some(id => typeof id !== 'string' || !/^[a-f0-9]+-[a-f0-9]+$/.test(id)) ||
      new Set(expected).size !== expected.length ||
      !Array.isArray(observed) || observed.length !== expected.length ||
      new Set(observed).size !== observed.length ||
      expected.some(id => !observed.includes(id))) {
    throw new Error('Validation test inventory did not match trusted policy.');
  }
}

function assertReceipt(receipt, binding) {
  const { ids, counts } = receipt ?? {};
  if (!Array.isArray(ids) || !ids.length || receipt.sourceSha !== binding.sha ||
      receipt.result !== 'passed' || receipt.cleanup !== 'passed' ||
      counts?.selected !== ids.length || counts.passed !== ids.length ||
      counts.failed !== 0 || counts.skipped !== 0) {
    throw new Error('Validation receipt did not prove complete execution and cleanup.');
  }
}

export function fullValidationStatus({
  binding, run, jobs, evidence, signature, observerKey, inventory, mergeRequest, pipeline,
}) {
  assertValidationRun(run, { ...binding, profile: 'full' });
  assertFullJobs(jobs);
  if (jobs.jobs.some(job => job.run_id !== binding.runId || job.run_attempt !== 1 ||
      job.head_sha !== binding.approvedWorkflowSha)) {
    throw new Error('GitHub Actions jobs did not match the dispatched run and attempt.');
  }
  if (observerKey?.asymmetricKeyType !== 'ed25519' || observerKey.type !== 'public' ||
      !verify(null, evidence, observerKey, signature)) {
    throw new Error('Validation evidence was not signed by the trusted observer.');
  }

  const { provenance, shards, smoke } = JSON.parse(evidence);
  const { sha, sourceRef, runId, approvedWorkflowSha, pipelineId, mergeRequestIid } = binding;
  if (!Number.isSafeInteger(pipelineId) || pipelineId < 1 ||
      !Number.isSafeInteger(mergeRequestIid) || mergeRequestIid < 1 ||
      provenance?.sourceSha !== sha || provenance.sourceRef !== sourceRef ||
      provenance.workflowSha !== approvedWorkflowSha || provenance.repository !== workflowRepository ||
      provenance.runId !== runId || provenance.attempt !== 1 ||
      provenance.gitlabProjectId !== projectId || provenance.pipelineId !== pipelineId ||
      provenance.mergeRequestIid !== mergeRequestIid || provenance.targetBranch !== 'develop') {
    throw new Error('Signed evidence was not bound to this GitLab candidate and GitHub attempt.');
  }

  if (!Array.isArray(shards) || shards.length !== 4 ||
      ![1, 2, 3, 4].every(shard => shards.some(receipt => receipt?.shard === shard))) {
    throw new Error('Expected exactly four distinct browser shard receipts.');
  }
  for (const shard of shards) assertReceipt(shard, binding);
  assertInventory(shards.flatMap(shard => shard.ids), inventory.browser);

  assertReceipt(smoke, binding);
  if (!Array.isArray(smoke.projects) || smoke.projects.length !== smokeProjects.size) {
    throw new Error('Missing required Auth/API smoke projects.');
  }
  for (const [project, policy] of smokeProjects) {
    const result = smoke.projects.find(entry => entry?.project === project);
    const expected = inventory.smoke[project];
    if (result?.file !== policy.file || !Array.isArray(expected) || expected.length < policy.minimum) {
      throw new Error('Auth/API smoke project did not match trusted policy.');
    }
    assertInventory(result.ids, expected);
  }
  assertInventory(smoke.ids, smoke.projects.flatMap(project => project.ids));

  const sourceBranch = sourceRef.slice('refs/heads/'.length);
  if (mergeRequest?.iid !== mergeRequestIid || mergeRequest.state !== 'opened' ||
      mergeRequest.target_branch !== 'develop' || mergeRequest.source_branch !== sourceBranch ||
      mergeRequest.source_project_id !== projectId || mergeRequest.target_project_id !== projectId ||
      mergeRequest.sha !== sha || mergeRequest.head_pipeline?.id !== pipelineId ||
      pipeline?.id !== pipelineId || pipeline.project_id !== projectId || pipeline.sha !== sha ||
      pipeline.source !== 'merge_request_event' || pipeline.ref !== 'refs/merge-requests/' + mergeRequestIid + '/head') {
    throw new Error('GitLab pipeline is not the current canonical MR pipeline for this revision.');
  }

  return {
    state: 'success',
    name: 'Blacksmith / Gymtrack validation',
    ref: pipeline.ref,
    pipeline_id: pipelineId,
    target_url: 'https://github.com/' + workflowRepository + '/actions/runs/' + runId,
  };
}

export async function publishFullValidationStatus({ gitlab, ...input }) {
  const { binding } = input;
  if (!Number.isSafeInteger(binding.mergeRequestIid) || binding.mergeRequestIid < 1 ||
      !Number.isSafeInteger(binding.pipelineId) || binding.pipelineId < 1) {
    throw new Error('Missing trusted GitLab pipeline binding.');
  }
  const project = 'projects/' + projectId;
  const pipeline = await gitlab(project + '/pipelines/' + binding.pipelineId);
  const mergeRequest = await gitlab(project + '/merge_requests/' + binding.mergeRequestIid);
  const status = fullValidationStatus({ ...input, pipeline, mergeRequest });
  return gitlab(project + '/statuses/' + binding.sha, status);
}
