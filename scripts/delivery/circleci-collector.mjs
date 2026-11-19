// CircleCI read-only evidence collector (MR04 split 2).
//
// This module collects complete exact-revision CI evidence from the CircleCI
// API v2 by reading service responses, normalizes them to the MR03 CI schema,
// and invokes the canonical MR03 validator (validateCiEvidence). It grants no
// authority by itself: it returns a decision envelope {accepted, evidence,
// reason, provenance} where `evidence` is the validator's normalized frozen
// copy on acceptance and null on denial.
//
// Boundaries (fail closed throughout):
// - Read-only GET requests only, against the trusted origin supplied by the
//   caller's transport client. No module-level network, no CLI, no candidate
//   code execution: importing this module performs no I/O.
// - Service facts are never filled from `expected`: SHA, ref, project,
//   pipeline, workflow, job identity and executed-config identity all come
//   from authenticated service responses; `expected` is only compared.
// - One complete execution only. Jobs are never unioned across workflow
//   reruns/retries: a full rerun is a separate execution and this collector
//   reads exactly one selected workflow instance.
// - Unknown or ambiguous provenance denies the whole decision. Denials carry
//   bounded stable reason codes and sanitized messages; raw exceptions and
//   response bodies never appear in the envelope.
//
// Executed-configuration rule (documented, fail closed): the executed
// configuration is the CircleCI pipeline's `compiled` config (the configuration
// after orb expansion, i.e. what CircleCI actually executed). The collector
// computes SHA-256 over the UTF-8 bytes of that `compiled` string and compares
// it to the protected `expected.configDigest`. A source `.circleci/config.yml`
// hash is NOT the executed-config hash and is never accepted as a substitute.
// Pipelines that use setup workflows / dynamic continuation (non-empty
// `setup-config` or `compiled-setup-config`, or a workflow tagged `setup`)
// are UNSUPPORTED: the executed configuration spans multiple phases and a
// single digest cannot be trusted, so collection denies with
// `executed-config-unsupported` rather than guessing. The owner must publish
// the approved digest using this exact rule (SHA-256 of the `compiled`
// string's UTF-8 bytes) in the protected policy.
//
// Run/supersession semantics: the collector enumerates every other execution
// with the same workflow name, same app SHA, same branch and same project
// ("relevant runs") across all related pipelines for the candidate, using
// service identity (pipeline number/IDs and `created_at`) for ordering. A
// failed / unknown / in-flight run requires explicit supersession by the
// selected execution; a newer such run can never be hidden by selecting an
// older green one (the MR03 validator enforces the ordering rule, and this
// collector must enumerate it so the rule can fire).
//
// See scripts/delivery/fixtures/evidence-collection/circleci/README.md for the
// endpoint/field table, status mappings, synthetic fixture provenance and the
// full unsupported-capability list.

import { createHash } from 'node:crypto';
import { validateCiEvidence } from './evidence-contract.mjs';
import { requiredJobsForWorkflow } from '../ci/circleci-evidence.mjs';

export const CIRCLECI_COLLECTOR_REASON_CODES = Object.freeze([
  'accepted',
  'invalid-arguments',
  'api-auth-failed',
  'api-rate-limited',
  'api-unavailable',
  'malformed-response',
  'identity-mismatch',
  'unknown-status',
  'pagination-incomplete',
  'related-runs-incomplete',
  'workflow-not-terminal-success',
  'pipeline-errored',
  'executed-config-unverifiable',
  'executed-config-unsupported',
  'executed-config-digest-mismatch',
  'job-set-incomplete',
  'supersession-violation',
  'evidence-denied',
]);

export const CIRCLECI_DEFAULT_LIMITS = Object.freeze({
  maxPagesPerList: 25,
  maxJobs: 200,
  maxRelatedPipelines: 200,
  maxRelatedWorkflows: 200,
});

const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

// CircleCI API v2 workflow `status` enum -> MR03 run status mapping.
// Success stays success. Terminal non-success maps to failed. Anything that
// is not terminal maps to in-flight (it blocks authorization while it runs).
// Any status outside the documented API enum denies as unknown, never guessed.
const WORKFLOW_STATUS_MAP = Object.freeze({
  success: 'success',
  failed: 'failed',
  error: 'failed',
  failing: 'failed',
  canceled: 'failed',
  running: 'in-flight',
  not_run: 'in-flight',
  on_hold: 'in-flight',
  unauthorized: 'in-flight',
});

// CircleCI API v2 job `status` enum values that are recognized (and therefore
// mappable). Only `success` satisfies the MR03 validator; every other known
// status is passed through so the validator (or the explicit checks below)
// denies. Anything outside this set is unknown and denies at the collector.
const KNOWN_JOB_STATUSES = new Set([
  'success',
  'running',
  'not_run',
  'failed',
  'retried',
  'queued',
  'not_running',
  'infrastructure_fail',
  'timedout',
  'on_hold',
  'terminated-unknown',
  'blocked',
  'canceled',
  'unauthorized',
]);

class CollectorDenial extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'CollectorDenial';
    this.code = code;
  }
}

function deny(code, message) {
  throw new CollectorDenial(code, message);
}

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype || Object.getPrototypeOf(value) === null)
  );
}

function assertPlainObject(value, label) {
  if (!isPlainObject(value)) deny('invalid-arguments', `${label} must be a plain object.`);
  return value;
}

function assertExactKeys(value, keys, label) {
  const actual = Object.keys(value);
  const unknown = actual.filter((key) => !keys.includes(key));
  if (unknown.length > 0) deny('invalid-arguments', `${label} contains unknown field(s): ${unknown.join(', ')}.`);
  const missing = keys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) deny('invalid-arguments', `${label} is missing field(s): ${missing.join(', ')}.`);
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    deny('invalid-arguments', `${label} must be a non-empty string.`);
  }
  return value;
}

function assertUuid(value, label) {
  if (typeof value !== 'string' || !UUID.test(value)) {
    deny('invalid-arguments', `${label} must be a CircleCI UUID string.`);
  }
  return value;
}

function normalizeUtcTime(value, label) {
  if (typeof value !== 'string' || !UTC_TIME.test(value) || Number.isNaN(Date.parse(value))) {
    deny('malformed-response', `${label} must be a UTC timestamp in ISO form with Z.`);
  }
  return new Date(value).toISOString();
}

function normalizeNow(now) {
  if (now instanceof Date) {
    if (Number.isNaN(now.getTime())) deny('invalid-arguments', 'now must be a valid date or UTC timestamp.');
    return now.toISOString();
  }
  return normalizeUtcTime(now, 'now');
}

// `expected.ref` must be a plain branch ref; tag or other refs are unsupported
// because CircleCI branch-based related-run enumeration cannot bind them.
function branchFromRef(ref) {
  assertNonEmptyString(ref, 'expected.ref');
  const prefix = 'refs/heads/';
  if (!ref.startsWith(prefix)) {
    deny('invalid-arguments', 'expected.ref must be a refs/heads/<branch> ref; tag and other refs are unsupported.');
  }
  const branch = ref.slice(prefix.length);
  if (branch.length === 0 || /\s/.test(branch) || branch.split('/').some((part) => part.length === 0 || part === '.' || part === '..')) {
    deny('invalid-arguments', 'expected.ref branch must be a valid branch name.');
  }
  return branch;
}

function parseSelection(selection) {
  assertPlainObject(selection, 'selection');
  assertExactKeys(selection, ['projectSlug', 'workflowInstanceId'], 'selection');
  const projectSlug = assertNonEmptyString(selection.projectSlug, 'selection.projectSlug');
  const segments = projectSlug.split('/');
  if (
    segments.length !== 3 ||
    segments.some((segment) => segment.length === 0 || /\s/.test(segment) || segment === '.' || segment === '..')
  ) {
    deny('invalid-arguments', 'selection.projectSlug must be a three-segment CircleCI project slug.');
  }
  return {
    projectSlug,
    workflowInstanceId: assertUuid(selection.workflowInstanceId, 'selection.workflowInstanceId'),
  };
}

function parseExpected(expected) {
  assertPlainObject(expected, 'expected');
  assertExactKeys(
    expected,
    ['appSha', 'ref', 'pipelineId', 'projectId', 'workflow', 'jobSetVersion', 'configDigest'],
    'expected',
  );
  const appSha = expected.appSha;
  if (typeof appSha !== 'string' || !HEX_40.test(appSha)) {
    deny('invalid-arguments', 'expected.appSha must be a lowercase 40-hex SHA.');
  }
  const configDigest = expected.configDigest;
  if (typeof configDigest !== 'string' || !HEX_64.test(configDigest)) {
    deny('invalid-arguments', 'expected.configDigest must be a lowercase 64-hex digest.');
  }
  const ref = assertNonEmptyString(expected.ref, 'expected.ref');
  const pipelineId = assertUuid(expected.pipelineId, 'expected.pipelineId');
  const projectId = assertNonEmptyString(expected.projectId, 'expected.projectId');
  const workflow = assertNonEmptyString(expected.workflow, 'expected.workflow');
  const jobSetVersion = assertNonEmptyString(expected.jobSetVersion, 'expected.jobSetVersion');
  return { appSha, ref, pipelineId, projectId, workflow, jobSetVersion, configDigest };
}

function parseLimits(limits) {
  const merged = { ...CIRCLECI_DEFAULT_LIMITS };
  if (limits === undefined) return merged;
  assertPlainObject(limits, 'limits');
  for (const key of Object.keys(limits)) {
    if (!Object.hasOwn(CIRCLECI_DEFAULT_LIMITS, key)) {
      deny('invalid-arguments', `limits contains unknown field: ${key}.`);
    }
  }
  for (const [key, value] of Object.entries(limits)) {
    if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1 || value > 10000) {
      deny('invalid-arguments', `limits.${key} must be a positive safe integer up to 10000.`);
    }
    merged[key] = value;
  }
  return merged;
}

function parseClient(client) {
  if (!client || typeof client !== 'object' || typeof client.get !== 'function') {
    deny('invalid-arguments', 'client must be an object exposing a get(path, query) function.');
  }
  return client;
}

function escapePathSegment(segment) {
  return encodeURIComponent(segment);
}

function encodeProjectSlugPath(projectSlug) {
  return projectSlug.split('/').map(escapePathSegment).join('/');
}

// Classify a transport failure without ever copying its message into the
// envelope (transport errors may echo bodies or credentials).
function classifyApiError(error, step) {
  const status = error && typeof error === 'object' && typeof error.status === 'number' ? error.status : null;
  if (status === 401 || status === 403) {
    deny('api-auth-failed', `CircleCI authentication or authorization failed during ${step}.`);
  }
  if (status === 429) {
    deny('api-rate-limited', `CircleCI rate limiting was hit during ${step}; the whole collection is denied.`);
  }
  deny('api-unavailable', `CircleCI request failed during ${step}; the whole collection is denied.`);
}

async function serviceGet(client, path, query, step) {
  let result;
  try {
    result = await client.get(path, query ?? {});
  } catch (error) {
    classifyApiError(error, step);
  }
  if (!isPlainObject(result) || !isPlainObject(result.body)) {
    deny('malformed-response', `CircleCI response during ${step} must be an object with an object body.`);
  }
  return result.body;
}

function requireStringField(body, field, step) {
  const value = body?.[field];
  if (typeof value !== 'string' || value.length === 0) {
    deny('malformed-response', `CircleCI ${step} response is missing string field "${field}".`);
  }
  return value;
}

function fieldEquals(actual, expectedValue, label) {
  if (actual !== expectedValue) {
    deny('identity-mismatch', `${label} does not match the trusted selection or expected identity.`);
  }
}

// Fetch all pages of a CircleCI list endpoint and return every item. Any
// incomplete outcome (token cycle, wrong-typed token, non-array items,
// exceeding the page cap) fails closed; there is no partial page set.
async function fetchAllPages(client, path, baseQuery, limits, step, { onItem } = {}) {
  const items = [];
  const seenTokens = new Set();
  let pageToken = null;
  for (let page = 0; ; page += 1) {
    if (page >= limits.maxPagesPerList) {
      deny('pagination-incomplete', `${step} exceeded the maximum of ${limits.maxPagesPerList} pages; collection is denied.`);
    }
    const query = { ...baseQuery };
    if (pageToken !== null) query['page-token'] = pageToken;
    const body = await serviceGet(client, path, query, step);
    if (!Array.isArray(body.items)) {
      deny('malformed-response', `${step} response items must be an array.`);
    }
    for (const item of body.items) {
      onItem?.(item);
      items.push(item);
    }
    const next = body.next_page_token;
    if (next === null || next === '') {
      return items;
    }
    if (typeof next !== 'string' || next.length === 0) {
      deny('malformed-response', `${step} response next_page_token must be a string or null.`);
    }
    if (seenTokens.has(next)) {
      deny('pagination-incomplete', `${step} returned a repeated page token; collection is denied.`);
    }
    seenTokens.add(next);
    pageToken = next;
  }
}

function mapWorkflowRunStatus(status, label) {
  const mapped = WORKFLOW_STATUS_MAP[status];
  if (mapped === undefined) {
    deny('unknown-status', `${label} has unknown CircleCI status ${JSON.stringify(status)}; collection is denied.`);
  }
  return mapped;
}

function parsePipelineRecord(body, step) {
  if (!isPlainObject(body)) deny('malformed-response', `CircleCI ${step} response must be an object.`);
  const id = requireStringField(body, 'id', step);
  const projectSlug = requireStringField(body, 'project_slug', step);
  if (!Array.isArray(body.errors)) {
    deny('malformed-response', `CircleCI ${step} response errors must be an array.`);
  }
  const vcs = body.vcs ?? null;
  return { id, projectSlug, errors: body.errors, state: body.state ?? null, vcs, raw: body };
}

function parseWorkflowRecord(body, step) {
  if (!isPlainObject(body)) deny('malformed-response', `CircleCI ${step} response must be an object.`);
  return {
    id: requireStringField(body, 'id', step),
    name: requireStringField(body, 'name', step),
    pipelineId: requireStringField(body, 'pipeline_id', step),
    projectSlug: requireStringField(body, 'project_slug', step),
    status: typeof body.status === 'string' ? body.status : null,
    createdAt: typeof body.created_at === 'string' ? body.created_at : null,
    tag: typeof body.tag === 'string' ? body.tag : null,
    raw: body,
  };
}

/**
 * Collect complete exact-revision CircleCI evidence for one execution.
 *
 * Argument contract: `collectCiEvidence({ client, expected, selection, now, limits })`.
 * - `client`: read-only transport from split 1 (`createReadOnlyClient`).
 *   Only `client.get(path, query)` is used; it resolves to `{ body, headers, url }`.
 *   Every request is a bounded GET against the trusted origin; no redirects or
 *   credential forwarding happen here. No network occurs at import time.
 * - `expected`: protected expectations with exactly
 *   `{ appSha, ref, pipelineId, projectId, workflow, jobSetVersion, configDigest }`
 *   (identical to the MR03 validator's `expected`). `appSha` is a lowercase
 *   40-hex SHA, `ref` is `refs/heads/<branch>`, `configDigest` is the approved
 *   SHA-256 of the executed `compiled` CircleCI config (see header rule),
 *   `workflow` names a canonical workflow in
 *   `scripts/ci/circleci-evidence.mjs`, `pipelineId`/`projectId`/`jobSetVersion`
 *   are protected identities. These values are compared, never substituted for
 *   service facts.
 * - `selection`: trusted routing with exactly `{ projectSlug, workflowInstanceId }`.
 *   `projectSlug` is the three-segment CircleCI project slug (an opaque
 *   identifier such as `circleci/<org-id>/<project-id>` for GitLab/GitHub-App
 *   projects); `workflowInstanceId` is the CircleCI UUID of the single workflow
 *   execution to collect. The workflow id is caller-selected routing; every
 *   identity property of that execution is still verified from the service.
 * - `now`: observation clock, a UTC timestamp string (`...Z`) or a `Date`.
 *   It becomes `observedAtUtc` in the normalized evidence and provenance.
 * - `limits`: optional `{ maxPagesPerList, maxJobs, maxRelatedPipelines,
 *   maxRelatedWorkflows }`; defaults are `CIRCLECI_DEFAULT_LIMITS`. Exceeding
 *   any limit denies the whole decision (partial sets never pass).
 *
 * Returns a decision envelope `{ accepted, evidence, reason, provenance }`.
 * On acceptance `evidence` is the frozen normalized evidence returned by the
 * canonical `validateCiEvidence` and `reason.code` is `'accepted'`. On denial
 * `evidence` is `null` and `reason` is `{ code, message }` with a bounded
 * code from `CIRCLECI_COLLECTOR_REASON_CODES` and a sanitized description.
 * `provenance` carries sanitized source references and observation context
 * only (no tokens, headers, or response bodies). The envelope does not grant
 * authority; MR05 isolation and MR06 durable history remain prerequisites for
 * any operational use.
 */
export async function collectCiEvidence({ client, expected, selection, now, limits } = {}) {
  let provenance = { sourceApiRef: null, observedAtUtc: null, projectSlug: null, workflowInstanceId: null, pipelineId: null };
  try {
    parseClient(client);
    const expectedChecked = parseExpected(expected);
    const selectionChecked = parseSelection(selection);
    const observedAtUtc = normalizeNow(now);
    const limitsChecked = parseLimits(limits);
    const branch = branchFromRef(expectedChecked.ref);
    const requiredJobs = requiredJobsForWorkflow(expectedChecked.workflow);
    const requiredSet = new Set(requiredJobs);

    provenance = {
      sourceApiRef: `circleci:v2 workflow/${selectionChecked.workflowInstanceId} pipeline/${expectedChecked.pipelineId}`,
      observedAtUtc,
      projectSlug: selectionChecked.projectSlug,
      workflowInstanceId: selectionChecked.workflowInstanceId,
      pipelineId: expectedChecked.pipelineId,
    };

    const slugPath = encodeProjectSlugPath(selectionChecked.projectSlug);

    // 1. Project identity (service-backed; the slug is the routing truth).
    const projectBody = await serviceGet(client, `/project/${slugPath}`, {}, 'project lookup');
    if (!isPlainObject(projectBody)) deny('malformed-response', 'CircleCI project lookup response must be an object.');
    const serviceSlug = requireStringField(projectBody, 'slug', 'project lookup');
    fieldEquals(serviceSlug, selectionChecked.projectSlug, 'CircleCI project slug');
    const serviceProjectId = requireStringField(projectBody, 'id', 'project lookup');
    fieldEquals(UUID.test(expectedChecked.projectId) ? serviceProjectId : serviceSlug,
      expectedChecked.projectId, 'CircleCI project id');
    provenance.projectId = serviceProjectId;

    // 2. Selected workflow execution (the single execution under collection).
    const workflowBody = await serviceGet(client, `/workflow/${selectionChecked.workflowInstanceId}`, {}, 'workflow lookup');
    const workflow = parseWorkflowRecord(workflowBody, 'workflow lookup');
    fieldEquals(workflow.id, selectionChecked.workflowInstanceId, 'CircleCI workflow id');
    fieldEquals(workflow.pipelineId, expectedChecked.pipelineId, 'CircleCI workflow pipeline');
    fieldEquals(workflow.projectSlug, selectionChecked.projectSlug, 'CircleCI workflow project');
    fieldEquals(workflow.name, expectedChecked.workflow, 'CircleCI workflow name');
    const workflowStatus = workflow.status;
    if (workflowStatus !== 'success') {
      deny(
        'workflow-not-terminal-success',
        `Selected workflow status is not terminal success; collection is denied.`,
      );
    }
    if (workflow.tag !== null) {
      deny('identity-mismatch', 'Selected workflow is a setup workflow execution; setup workflows are unsupported.');
    }
    if (workflow.createdAt === null) {
      deny('malformed-response', 'CircleCI workflow lookup response is missing created_at.');
    }
    const startedAtUtc = normalizeUtcTime(workflow.createdAt, 'CircleCI workflow created_at');

    // 3. Selected pipeline (source SHA / branch identity).
    const pipelineBody = await serviceGet(client, `/pipeline/${expectedChecked.pipelineId}`, {}, 'pipeline lookup');
    const pipeline = parsePipelineRecord(pipelineBody, 'pipeline lookup');
    fieldEquals(pipeline.id, expectedChecked.pipelineId, 'CircleCI pipeline id');
    fieldEquals(pipeline.projectSlug, selectionChecked.projectSlug, 'CircleCI pipeline project');
    if (pipeline.state === 'errored' || pipeline.errors.length > 0) {
      deny('pipeline-errored', 'Selected pipeline carries errors; collection is denied.');
    }
    if (!isPlainObject(pipeline.vcs)) {
      deny('malformed-response', 'CircleCI pipeline lookup response is missing vcs.');
    }
    if (typeof pipeline.vcs.revision !== 'string' || pipeline.vcs.revision.length === 0) {
      deny('malformed-response', 'CircleCI pipeline vcs.revision must be a non-empty string.');
    }
    if (typeof pipeline.vcs.branch !== 'string' || pipeline.vcs.branch.length === 0) {
      deny('identity-mismatch', 'Selected pipeline has no branch identity; tag pipelines are unsupported.');
    }
    if (pipeline.vcs.tag) {
      deny('identity-mismatch', 'Selected pipeline ran from a tag rather than the expected branch.');
    }
    fieldEquals(pipeline.vcs.revision, expectedChecked.appSha, 'CircleCI pipeline revision (appSha)');
    fieldEquals(pipeline.vcs.branch, branch, 'CircleCI pipeline branch (ref)');

    // 4. Executed configuration provenance. Only the compiled (effective,
    //    orb-expanded) config counts; setup/continuation pipelines deny.
    const configBody = await serviceGet(client, `/pipeline/${expectedChecked.pipelineId}/config`, {}, 'pipeline config lookup');
    if (!isPlainObject(configBody)) deny('malformed-response', 'CircleCI pipeline config response must be an object.');
    const setupConfig = typeof configBody['setup-config'] === 'string' ? configBody['setup-config'] : null;
    const compiledSetup = typeof configBody['compiled-setup-config'] === 'string' ? configBody['compiled-setup-config'] : null;
    if ((setupConfig !== null && setupConfig.length > 0) || (compiledSetup !== null && compiledSetup.length > 0)) {
      deny(
        'executed-config-unsupported',
        'Pipeline uses setup workflows or dynamic continuation; executed-configuration provenance is unsupported and collection is denied.',
      );
    }
    if (typeof configBody.compiled !== 'string' || configBody.compiled.length === 0) {
      deny('executed-config-unverifiable', 'Pipeline config response has no compiled configuration; collection is denied.');
    }
    const configDigest = createHash('sha256').update(configBody.compiled, 'utf8').digest('hex');
    if (!HEX_64.test(configDigest)) {
      deny('executed-config-unverifiable', 'Computed executed-config digest is malformed; collection is denied.');
    }
    if (configDigest !== expectedChecked.configDigest) {
      deny('executed-config-digest-mismatch', 'Executed compiled-config digest does not match the approved policy digest.');
    }
    provenance.executedConfigSource = 'compiled';

    // 5. Complete jobs for the selected execution (full pagination).
    const seenJobIds = new Set();
    const jobItems = await fetchAllPages(
      client,
      `/workflow/${selectionChecked.workflowInstanceId}/job`,
      {},
      limitsChecked,
      'workflow job list',
    );
    if (jobItems.length > limitsChecked.maxJobs) {
      deny('related-runs-incomplete', `Selected workflow returned more than ${limitsChecked.maxJobs} jobs; collection is denied.`);
    }
    const normalizedJobs = [];
    const seenNames = new Set();
    for (const item of jobItems) {
      const name = requireStringField(item, 'name', 'job list');
      const serviceId = requireStringField(item, 'id', 'job list');
      if (!UUID.test(serviceId)) {
        deny('malformed-response', `CircleCI job "${name}" id must be a UUID.`);
      }
      if (seenJobIds.has(serviceId)) {
        deny('malformed-response', `CircleCI job list repeats service job id "${serviceId}".`);
      }
      seenJobIds.add(serviceId);
      if (seenNames.has(name)) {
        deny('job-set-incomplete', `CircleCI job list repeats job "${name}" in one execution.`);
      }
      seenNames.add(name);
      if (item.project_slug !== selectionChecked.projectSlug) {
        deny('identity-mismatch', `CircleCI job "${name}" belongs to a different project.`);
      }
      const status = item.status;
      if (typeof status !== 'string' || !KNOWN_JOB_STATUSES.has(status)) {
        deny('unknown-status', `CircleCI job "${name}" has unknown status; collection is denied.`);
      }
      if (item.type !== undefined && item.type !== 'build') {
        deny('identity-mismatch', `CircleCI job "${name}" is an approval-type job; approval jobs are unsupported.`);
      }
      if (!requiredSet.has(name)) {
        deny('job-set-incomplete', `CircleCI job "${name}" is not in the canonical job set for "${expectedChecked.workflow}".`);
      }
      normalizedJobs.push({
        name,
        serviceId,
        status,
        pipelineId: expectedChecked.pipelineId,
        workflowInstanceId: selectionChecked.workflowInstanceId,
        projectId: expectedChecked.projectId,
      });
    }
    for (const name of requiredJobs) {
      if (!seenNames.has(name)) {
        deny('job-set-incomplete', `CircleCI execution is missing required job "${name}".`);
      }
    }
    provenance.jobCount = normalizedJobs.length;

    // 6. Related executions for the same candidate: every other pipeline for
    //    this branch whose VCS revision equals the candidate SHA, then every
    //    workflow in those pipelines with the same workflow name. Full
    //    pagination everywhere; anything incomplete denies.
    const seenPipelineIds = new Set();
    const pipelineItems = await fetchAllPages(
      client,
      `/project/${slugPath}/pipeline`,
      { branch },
      limitsChecked,
      'related pipeline list',
      {
        onItem: (item) => {
          if (!isPlainObject(item)) deny('malformed-response', 'CircleCI pipeline entries must be objects.');
          // Every entry for the branch must carry service identity. An entry
          // without vcs could hide a relevant run for the candidate, so it
          // denies rather than being silently filtered out.
          if (!isPlainObject(item.vcs) || typeof item.vcs.revision !== 'string' || item.vcs.revision.length === 0) {
            deny('malformed-response', 'CircleCI related pipeline entries must carry a revision.');
          }
          if (item.project_slug !== selectionChecked.projectSlug ||
              typeof item.vcs.branch !== 'string' || item.vcs.branch !== branch ||
              typeof item.id !== 'string' || !UUID.test(item.id)) {
            deny('identity-mismatch', 'Related pipeline identity is missing or does not match.');
          }
          const id = item.id;
          if (id !== null) {
            if (seenPipelineIds.has(id)) {
              deny('malformed-response', `Related pipeline list repeats pipeline id "${id}".`);
            }
            seenPipelineIds.add(id);
          }
        },
      },
    );
    if (pipelineItems.length > limitsChecked.maxRelatedPipelines) {
      deny('related-runs-incomplete', `Project returned more than ${limitsChecked.maxRelatedPipelines} pipelines; enumeration is denied.`);
    }
    const candidatePipelines = pipelineItems.filter(
      (item) =>
        isPlainObject(item) &&
        item.project_slug === selectionChecked.projectSlug &&
        isPlainObject(item.vcs) &&
        item.vcs.revision === expectedChecked.appSha &&
        item.vcs.branch === branch &&
        !item.vcs.tag,
    );
    if (!candidatePipelines.some((item) => item.id === expectedChecked.pipelineId)) {
      deny('related-runs-incomplete', 'The selected pipeline was absent from complete enumeration.');
    }
    provenance.relatedPipelineCount = candidatePipelines.length;

    const supersededRuns = [];
    const seenWorkflowIds = new Set([selectionChecked.workflowInstanceId]);
    let relatedWorkflowCount = 0;
    let selectedWorkflowEnumerated = false;
    for (const candidate of candidatePipelines) {
      const candidatePipelineId = candidate.id;
      if (typeof candidatePipelineId !== 'string' || !UUID.test(candidatePipelineId)) {
        deny('malformed-response', 'Related pipeline entry is missing a UUID pipeline id.');
      }
      const candidateRevision = candidate.vcs.revision;
      const candidateBranch = candidate.vcs.branch;
      // The pipeline list already filtered on revision/branch, but re-verify
      // each candidate so a replayed page cannot smuggle another candidate.
      fieldEquals(candidateRevision, expectedChecked.appSha, 'Related pipeline revision (appSha)');
      fieldEquals(candidateBranch, branch, 'Related pipeline branch (ref)');
      const workflowListItems = await fetchAllPages(
        client,
        `/pipeline/${candidatePipelineId}/workflow`,
        {},
        limitsChecked,
        'related workflow list',
      );
      for (const entry of workflowListItems) {
        const wf = parseWorkflowRecord(entry, 'related workflow list');
        fieldEquals(wf.pipelineId, candidatePipelineId, 'Related workflow pipeline');
        fieldEquals(wf.projectSlug, selectionChecked.projectSlug, 'Related workflow project');
        if (wf.name !== expectedChecked.workflow) continue;
        if (wf.id === selectionChecked.workflowInstanceId) {
          if (selectedWorkflowEnumerated) deny('malformed-response', 'Selected workflow is repeated in enumeration.');
          fieldEquals(candidatePipelineId, expectedChecked.pipelineId, 'Selected workflow pipeline');
          fieldEquals(wf.status, 'success', 'Selected workflow status recheck');
          selectedWorkflowEnumerated = true;
          continue;
        }
        if (seenWorkflowIds.has(wf.id)) {
          deny('malformed-response', `Related workflow list repeats workflow id "${wf.id}".`);
        }
        seenWorkflowIds.add(wf.id);
        relatedWorkflowCount += 1;
        if (relatedWorkflowCount > limitsChecked.maxRelatedWorkflows) {
          deny('related-runs-incomplete', `Project returned more than ${limitsChecked.maxRelatedWorkflows} related workflows; enumeration is denied.`);
        }
        if (wf.createdAt === null) {
          deny('malformed-response', 'Related workflow entry is missing created_at.');
        }
        const mappedStatus = mapWorkflowRunStatus(wf.status, `Related workflow "${wf.id}"`);
        supersededRuns.push({
          workflowInstanceId: wf.id,
          pipelineId: candidatePipelineId,
          appSha: expectedChecked.appSha,
          status: mappedStatus,
          supersededBy: mappedStatus === 'success' ? null : selectionChecked.workflowInstanceId,
          startedAtUtc: normalizeUtcTime(wf.createdAt, 'Related workflow created_at'),
        });
      }
    }
    if (!selectedWorkflowEnumerated) deny('related-runs-incomplete', 'Selected workflow absent from enumeration.');
    supersededRuns.sort((a, b) => Date.parse(a.startedAtUtc) - Date.parse(b.startedAtUtc));
    provenance.relatedRunCount = supersededRuns.length;

    // 7. Normalize and delegate the authorization decision to MR03.
    const evidence = {
      schemaVersion: 1,
      projectId: expectedChecked.projectId,
      ref: expectedChecked.ref,
      appSha: expectedChecked.appSha,
      pipelineId: expectedChecked.pipelineId,
      workflow: expectedChecked.workflow,
      workflowInstanceId: selectionChecked.workflowInstanceId,
      configDigest,
      jobSetVersion: expectedChecked.jobSetVersion,
      jobs: normalizedJobs,
      supersededRuns: supersededRuns.length === 0 ? null : supersededRuns,
      startedAtUtc,
      relatedRunsComplete: true,
      paginationComplete: true,
      observedAtUtc,
      sourceApiRef: provenance.sourceApiRef,
    };

    let validated;
    try {
      validated = validateCiEvidence({ evidence, expected: expectedChecked });
    } catch (error) {
      if (error?.code === 'EVIDENCE_DENIED') {
        const message = typeof error.message === 'string' ? error.message : 'CircleCI evidence was denied.';
        if (/supersede|supersededRuns/i.test(message)) {
          deny('supersession-violation', message);
        }
        if (/missing required job|not in the approved|repeats job|gate-only|partial|is not terminal success/i.test(message)) {
          deny('job-set-incomplete', message);
        }
        if (/does not match the expected value/i.test(message)) {
          deny('identity-mismatch', message);
        }
        if (/configDigest/i.test(message)) {
          deny('executed-config-digest-mismatch', message);
        }
        if (/paginationComplete|relatedRunsComplete|enumeration/i.test(message)) {
          deny('pagination-incomplete', message);
        }
        deny('evidence-denied', message);
      }
      throw error;
    }

    return {
      accepted: true,
      evidence: validated,
      reason: { code: 'accepted', message: 'CircleCI evidence accepted for the selected execution.' },
      provenance,
    };
  } catch (error) {
    if (error instanceof CollectorDenial) {
      return {
        accepted: false,
        evidence: null,
        reason: { code: error.code, message: `CircleCI evidence denied (${error.code}).` },
        provenance,
      };
    }
    // Any other failure (including unexpected validator throws or transport
    // bugs) fails closed without leaking the raw error text.
    return {
      accepted: false,
      evidence: null,
      reason: { code: 'api-unavailable', message: 'CircleCI collection failed safely; the whole decision is denied.' },
      provenance,
    };
  }
}
