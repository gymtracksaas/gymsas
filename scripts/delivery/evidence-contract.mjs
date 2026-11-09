import { createHash } from 'node:crypto';
// Pure versioned evidence contracts (final delivery plan section 4).
//
// This module specifies and validates human authority policy and normalized
// CI / review / release evidence records for other adapters to consume. It
// performs no network access, never triggers CI, and never grants authority
// by itself: it only accepts or rejects supplied evidence objects.
//
// Decisions (small, explicit, fail-closed):
// - Every validator throws an Error with `code === 'EVIDENCE_DENIED'` when
//   evidence is incomplete, malformed, unknown, or unauthorized. It never
//   returns a partial acceptance for invalid input. On success it returns a
//   normalized deep-frozen copy holding exactly the schema fields.
// - Unknown schema versions, unknown fields, and ambiguous types are always
//   rejected. Optional fields must be present as explicit null.
// - This file imports only the canonical job sets from
//   ../ci/circleci-evidence.mjs; it never imports sibling delivery modules.
// - Boundary: validators accept plain JS objects produced by the caller.
//   Callers parsing raw JSON text must reject duplicate keys before parsing,
//   because JSON parsing itself discards duplicates. This module cannot
//   detect them and does not claim to.
//
// Synthetic fixture IDs in tests/fixtures are test data only and do not
// represent verified owner identities; real allowlists must be supplied and
// verified by the owner before any future adapter activates.

// The canonical CI job sets are owned by scripts/ci/circleci-evidence.mjs.
// Import the exporter so the approved sets can never drift or be redefined here.
import { requiredJobsForWorkflow } from '../ci/circleci-evidence.mjs';

export const EVIDENCE_SCHEMA_VERSION = 1;

const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;
const CI_RUN_STATUSES = new Set(['success', 'failed', 'unknown', 'in-flight']);

function deny(message) {
  const error = new Error(message);
  error.code = 'EVIDENCE_DENIED';
  throw error;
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
  if (!isPlainObject(value)) deny(`${label} must be a plain object.`);
}

// Reject unknown fields and require every expected field to be present.
// A field present with `undefined` fails the subsequent type checks.
function assertExactKeys(value, keys, label) {
  const actual = Object.keys(value);
  const unknown = actual.filter((key) => !keys.includes(key));
  if (unknown.length > 0) deny(`${label} contains unknown field(s): ${unknown.join(', ')}.`);
  const missing = keys.filter((key) => !Object.hasOwn(value, key));
  if (missing.length > 0) deny(`${label} is missing field(s): ${missing.join(', ')}.`);
}

function assertSchemaVersion(value, label) {
  if (value !== EVIDENCE_SCHEMA_VERSION) {
    deny(`${label} has unsupported schemaVersion ${JSON.stringify(value)}; expected ${EVIDENCE_SCHEMA_VERSION}.`);
  }
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    deny(`${label} must be a non-empty string.`);
  }
  return value;
}

function assertBoolean(value, label) {
  if (typeof value !== 'boolean') deny(`${label} must be a boolean.`);
  return value;
}

// GitLab user IDs are numeric. Strings, floats, unsafe integers, booleans,
// zero and negatives are ambiguous or invalid and are rejected.
function assertUserId(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    deny(`${label} must be a positive safe integer GitLab user ID.`);
  }
  return value;
}

function assertHex(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    deny(`${label} must be a lowercase hex string matching ${pattern}.`);
  }
  return value;
}

function assertUtcTime(value, label) {
  if (typeof value !== 'string' || !UTC_TIME.test(value) || Number.isNaN(Date.parse(value))) {
    deny(`${label} must be a valid UTC timestamp string.`);
  }
  return value;
}

function assertUserIdAllowlist(value, label, { minLength = 1 } = {}) {
  if (!Array.isArray(value)) deny(`${label} must be an array of numeric GitLab user IDs.`);
  if (value.length < minLength) {
    deny(`${label} must name at least ${minLength} distinct user ID(s).`);
  }
  const seen = new Set();
  for (const id of value) {
    assertUserId(id, label);
    if (seen.has(id)) deny(`${label} contains duplicate user ID ${id}.`);
    seen.add(id);
  }
  return seen;
}

function deepFreeze(value) {
  if (value !== null && typeof value === 'object') {
    for (const child of Object.values(value)) deepFreeze(child);
    Object.freeze(value);
  }
  return value;
}

function assertBotExcluded(userId, policy, label) {
  if (policy.botIds !== null && policy.botIds.includes(userId)) {
    deny(`${label} identifies user ${userId} as a bot; bots never satisfy a human slot.`);
  }
}

/**
 * Validate the owner evidence policy (schemaVersion 1).
 *
 * Argument contract: `validateEvidencePolicy(policy)` where `policy` is a
 * plain object with exactly these fields:
 * - schemaVersion: 1
 * - policyVersion: non-empty string identifying the owner-issued policy
 *   revision (policy changes to reviewer authority are versioned and
 *   independently reviewed before adapters rely on them)
 * - reviewerIds: non-empty array of distinct numeric GitLab user IDs
 *   allowed to review merge requests
 * - releaserIds: array of at least 3 distinct numeric GitLab user IDs
 *   allowed to record release agreements
 * - reconcilerIds: non-empty array of distinct numeric GitLab user IDs
 *   allowed to reconcile holds and obligations
 * - botIds: array of distinct numeric GitLab user IDs verified as bots, or
 *   explicit null when no bot identities are claimed. An ID present in both
 *   botIds and any human allowlist is a conflicting identity and is denied.
 *
 * IDs must be the owner-verified human accounts for this deployment; the
 * allowlists are verified by the owner, never guessed. Returns a normalized
 * frozen copy of the policy. Throws EVIDENCE_DENIED on any rejection.
 */
export function validateEvidencePolicy(policy) {
  assertPlainObject(policy, 'Evidence policy');
  assertExactKeys(policy, ['schemaVersion', 'policyVersion', 'reviewerIds', 'releaserIds', 'reconcilerIds', 'botIds'], 'Evidence policy');
  assertSchemaVersion(policy.schemaVersion, 'Evidence policy');

  const policyVersion = assertNonEmptyString(policy.policyVersion, 'Evidence policy.policyVersion');
  const reviewerSet = assertUserIdAllowlist(policy.reviewerIds, 'Evidence policy.reviewerIds');
  const releaserSet = assertUserIdAllowlist(policy.releaserIds, 'Evidence policy.releaserIds', { minLength: 3 });
  const reconcilerSet = assertUserIdAllowlist(policy.reconcilerIds, 'Evidence policy.reconcilerIds');

  let botIds = null;
  if (policy.botIds !== null) {
    const botSet = assertUserIdAllowlist(policy.botIds, 'Evidence policy.botIds');
    for (const id of botSet) {
      if (reviewerSet.has(id)) deny(`Evidence policy names user ${id} both as a reviewer and a bot; conflicting identity.`);
      if (releaserSet.has(id)) deny(`Evidence policy names user ${id} both as a releaser and a bot; conflicting identity.`);
      if (reconcilerSet.has(id)) deny(`Evidence policy names user ${id} both as a reconciler and a bot; conflicting identity.`);
    }
    botIds = [...policy.botIds];
  }

  return deepFreeze({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    policyVersion,
    reviewerIds: [...policy.reviewerIds],
    releaserIds: [...policy.releaserIds],
    reconcilerIds: [...policy.reconcilerIds],
    botIds,
  });
}

function assertExpectedIdentityFields(expected, fields, label) {
  assertPlainObject(expected, label);
  assertExactKeys(expected, fields, label);
  return expected;
}

// Every non-null or non-boolean field must byte-match its expected value.
// Any mismatch (wrong SHA, ref, project, config, identity) denies authority.
function assertMatches(actual, expectedValue, label) {
  if (actual !== expectedValue) {
    deny(`${label} does not match the expected value.`);
  }
}

function validateSupersededRuns(runs, { selectedInstanceId, expectedAppSha, selectedStartedAtUtc }) {
  if (runs === null) return null;
  if (!Array.isArray(runs)) deny('CI evidence supersededRuns must be an array or explicit null.');
  const normalized = [];
  const seenInstances = new Set();
  for (const run of runs) {
    assertPlainObject(run, 'CI evidence superseded run');
    assertExactKeys(run, ['workflowInstanceId', 'pipelineId', 'appSha', 'status', 'supersededBy', 'startedAtUtc'], 'CI evidence superseded run');
    const startedAtUtc = assertUtcTime(run.startedAtUtc, 'CI run startedAtUtc');
    const instance = assertNonEmptyString(run.workflowInstanceId, 'CI superseded run.workflowInstanceId');
    if (seenInstances.has(instance)) deny(`CI evidence supersededRuns repeats workflow instance "${instance}".`);
    seenInstances.add(instance);
    if (instance === selectedInstanceId) {
      deny('CI evidence supersededRuns must not list the selected workflow instance itself.');
    }
    const pipelineId = assertNonEmptyString(run.pipelineId, 'CI superseded run.pipelineId');
    const appSha = assertHex(run.appSha, HEX_40, 'CI superseded run.appSha');
    assertMatches(appSha, expectedAppSha, 'CI superseded run.appSha');
    if (!CI_RUN_STATUSES.has(run.status)) {
      deny(`CI superseded run has unknown status ${JSON.stringify(run.status)}.`);
    }
    let supersededBy = null;
    if (run.supersededBy !== null) {
      supersededBy = assertNonEmptyString(run.supersededBy, 'CI superseded run.supersededBy');
      // Only the selected complete successful execution can supersede others.
      assertMatches(supersededBy, selectedInstanceId, 'CI superseded run.supersededBy');
    }
    // No authorization while a relevant run stays failed, unknown or in
    // flight unless it is explicitly superseded by the selected success.
    if (run.status === 'failed' && supersededBy === null) {
      deny(`CI superseded run "${instance}" failed without being explicitly superseded by the selected execution.`);
    }
    if ((run.status === 'unknown' || run.status === 'in-flight') && supersededBy === null) {
      deny(`CI superseded run "${instance}" is ${run.status}; authorization is denied while it is unresolved.`);
    }
    if (run.status !== 'success' && Date.parse(startedAtUtc) >= Date.parse(selectedStartedAtUtc)) deny('Selected execution cannot supersede a newer or ambiguously ordered run.');
    // Terminal-success runs are accepted even when not superseded.
    normalized.push({ workflowInstanceId: instance, pipelineId, appSha, status: run.status, supersededBy, startedAtUtc });
  }
  return normalized;
}

/**
 * Validate normalized CircleCI execution evidence (schemaVersion 1).
 *
 * Argument contract: `validateCiEvidence({ evidence, expected })`.
 * - `expected` is a plain object with exactly: appSha, ref, pipelineId,
 *   projectId, workflow, jobSetVersion, configDigest. These are the exact
 *   caller-selected candidate identities; the evidence must match every
 *   field. `jobSetVersion` and `configDigest` are the approved job-set and
 *   executed-config identities (lowercase 64-hex for the digest).
 * - `evidence` is a plain object with exactly: schemaVersion (1), projectId,
 *   ref, appSha, pipelineId, workflow, workflowInstanceId (the single
 *   selected execution), configDigest, jobSetVersion, jobs, supersededRuns,
 *   paginationComplete, observedAtUtc, sourceApiRef.
 * - jobs: array holding exactly the canonical required set for the workflow
 *   (imported from ../ci/circleci-evidence.mjs), each job a plain object
 *   with exactly name, serviceId, status, pipelineId, workflowInstanceId,
 *   projectId. Every status must be 'success'; every job must be associated
 *   with the evidence pipeline, workflow instance, and project. A subset
 *   (including a gate-only run) or any extra job is denied.
 * - supersededRuns: explicit null, or an array of runs for the same
 *   candidate that already started. Each run has exactly workflowInstanceId,
 *   pipelineId, appSha, status, supersededBy. Failed, unknown, and
 *   in-flight runs deny unless supersededBy is the selected instance;
 *   terminal-success runs are accepted.
 * - paginationComplete must be true; false (incomplete pagination) denies.
 * - observedAtUtc and sourceApiRef preserve when and from where the service
 *   observation was read; they are part of the normalized record.
 *
 * Returns a normalized frozen copy of the evidence. Throws
 * EVIDENCE_DENIED on any rejection.
 */
export function validateCiEvidence({ evidence, expected } = {}) {
  assertExpectedIdentityFields(
    expected,
    ['appSha', 'ref', 'pipelineId', 'projectId', 'workflow', 'jobSetVersion', 'configDigest'],
    'CI evidence expected identities',
  );
  const expectedRef = assertNonEmptyString(expected.ref, 'CI expected.ref');
  const expectedPipelineId = assertNonEmptyString(expected.pipelineId, 'CI expected.pipelineId');
  const expectedProjectId = assertNonEmptyString(expected.projectId, 'CI expected.projectId');
  const expectedWorkflow = assertNonEmptyString(expected.workflow, 'CI expected.workflow');
  const expectedJobSetVersion = assertNonEmptyString(expected.jobSetVersion, 'CI expected.jobSetVersion');
  const expectedAppSha = assertHex(expected.appSha, HEX_40, 'CI expected.appSha');
  const expectedConfigDigest = assertHex(expected.configDigest, HEX_64, 'CI expected.configDigest');

  // Unknown workflows cannot be validated against any canonical job set.
  const requiredJobs = requiredJobsForWorkflow(expectedWorkflow);
  const requiredSet = new Set(requiredJobs);

  assertPlainObject(evidence, 'CI evidence');
  assertExactKeys(
    evidence,
    ['schemaVersion', 'projectId', 'ref', 'appSha', 'pipelineId', 'workflow', 'workflowInstanceId', 'configDigest', 'jobSetVersion', 'jobs', 'supersededRuns', 'startedAtUtc', 'relatedRunsComplete', 'paginationComplete', 'observedAtUtc', 'sourceApiRef'],
    'CI evidence',
  );
  assertSchemaVersion(evidence.schemaVersion, 'CI evidence');

  if (evidence.relatedRunsComplete !== true) deny('Complete related execution enumeration is required.');
  const startedAtUtc = assertUtcTime(evidence.startedAtUtc, 'CI startedAtUtc');
  const projectId = assertNonEmptyString(evidence.projectId, 'CI evidence.projectId');
  const ref = assertNonEmptyString(evidence.ref, 'CI evidence.ref');
  const appSha = assertHex(evidence.appSha, HEX_40, 'CI evidence.appSha');
  const pipelineId = assertNonEmptyString(evidence.pipelineId, 'CI evidence.pipelineId');
  const workflow = assertNonEmptyString(evidence.workflow, 'CI evidence.workflow');
  const workflowInstanceId = assertNonEmptyString(evidence.workflowInstanceId, 'CI evidence.workflowInstanceId');
  const configDigest = assertHex(evidence.configDigest, HEX_64, 'CI evidence.configDigest');
  const jobSetVersion = assertNonEmptyString(evidence.jobSetVersion, 'CI evidence.jobSetVersion');

  assertMatches(projectId, expectedProjectId, 'CI evidence.projectId');
  assertMatches(ref, expectedRef, 'CI evidence.ref');
  assertMatches(appSha, expectedAppSha, 'CI evidence.appSha');
  assertMatches(pipelineId, expectedPipelineId, 'CI evidence.pipelineId');
  assertMatches(workflow, expectedWorkflow, 'CI evidence.workflow');
  assertMatches(jobSetVersion, expectedJobSetVersion, 'CI evidence.jobSetVersion');
  assertMatches(configDigest, expectedConfigDigest, 'CI evidence.configDigest');

  if (evidence.paginationComplete !== true) {
    deny('CI evidence paginationComplete must be true; incomplete pagination denies authority.');
  }
  const observedAtUtc = assertUtcTime(evidence.observedAtUtc, 'CI evidence.observedAtUtc');
  const sourceApiRef = assertNonEmptyString(evidence.sourceApiRef, 'CI evidence.sourceApiRef');

  if (!Array.isArray(evidence.jobs)) deny('CI evidence jobs must be an array.');
  const normalizedJobs = [];
  const seenNames = new Set();
  for (const job of evidence.jobs) {
    assertPlainObject(job, 'CI evidence job');
    assertExactKeys(job, ['name', 'serviceId', 'status', 'pipelineId', 'workflowInstanceId', 'projectId'], 'CI evidence job');
    const name = assertNonEmptyString(job.name, 'CI job.name');
    const serviceId = assertNonEmptyString(job.serviceId, 'CI job.serviceId');
    if (!requiredSet.has(name)) {
      deny(`CI evidence job "${name}" is not in the approved canonical job set for "${workflow}"; mixed or candidate-defined job sets are denied.`);
    }
    if (seenNames.has(name)) deny(`CI evidence repeats job "${name}".`);
    seenNames.add(name);
    if (job.status !== 'success') {
      deny(`CI job "${name}" status ${JSON.stringify(job.status)} is not terminal success; missing, failed, skipped, or in-flight jobs deny authority.`);
    }
    assertMatches(assertNonEmptyString(job.pipelineId, `CI job "${name}" pipelineId`), pipelineId, `CI job "${name}" pipelineId`);
    assertMatches(assertNonEmptyString(job.workflowInstanceId, `CI job "${name}" workflowInstanceId`), workflowInstanceId, `CI job "${name}" workflowInstanceId`);
    assertMatches(assertNonEmptyString(job.projectId, `CI job "${name}" projectId`), projectId, `CI job "${name}" projectId`);
    normalizedJobs.push({ name, serviceId, status: 'success', pipelineId, workflowInstanceId, projectId });
  }
  for (const name of requiredJobs) {
    if (!seenNames.has(name)) {
      deny(`CI evidence is missing required job "${name}"; a partial or gate-only run denies authority.`);
    }
  }

  const supersededRuns = validateSupersededRuns(evidence.supersededRuns, {
    selectedInstanceId: workflowInstanceId,
    selectedStartedAtUtc: startedAtUtc,
    expectedAppSha,
  });

  return deepFreeze({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    projectId,
    ref,
    appSha,
    pipelineId,
    workflow,
    workflowInstanceId,
    configDigest,
    jobSetVersion,
    jobs: normalizedJobs,
    supersededRuns,
    startedAtUtc,
    relatedRunsComplete: true,
    paginationComplete: true,
    observedAtUtc,
    sourceApiRef,
  });
}

function normalizeNote(note, subject, actionApprove, actionRevoke) {
  assertPlainObject(note, 'Evidence note');
  assertExactKeys(note, ['noteId', 'authorId', 'body', 'createdAtUtc', 'edited', 'bot'], 'Evidence note');
  const noteId = assertUserId(note.noteId, 'Note noteId');
  const authorId = assertUserId(note.authorId, 'Note authorId');
  assertNonEmptyString(note.body, 'Note body');
  // Exact-body matching: no trimming, no extra text, exact subjects only.
  // Anything else is inert discussion text, never an approval action.
  let action = null;
  if (note.body === `${actionApprove} ${subject}`) action = 'approve';
  if (note.body === `${actionRevoke} ${subject}`) action = 'revoke';
  const createdAtUtc = assertUtcTime(note.createdAtUtc, 'Note createdAtUtc');
  const edited = assertBoolean(note.edited, 'Note edited');
  const bot = assertBoolean(note.bot, 'Note bot');
  return { noteId, authorId, body: note.body, createdAtUtc, edited, bot, action };
}

function validatePriorObserved(priorObserved) {
  if (priorObserved === null) {
    deny('Evidence priorObserved history is missing; unknown observation history denies permission.');
  }
  assertPlainObject(priorObserved, 'Evidence priorObserved');
  assertExactKeys(priorObserved, ['complete', 'approvals', 'revocations'], 'Evidence priorObserved');
  if (priorObserved.complete !== true) {
    deny('Evidence priorObserved.complete must be true; unknown observation history denies permission.');
  }
  const parseList = (value, label) => {
    if (!Array.isArray(value)) deny(`Evidence priorObserved ${label} must be an array.`);
    return value.map((entry) => {
      assertPlainObject(entry, `Evidence priorObserved ${label} entry`);
      assertExactKeys(entry, ['noteId', 'authorId', 'subject', 'mrId', 'contentHash'], `Evidence priorObserved ${label} entry`);
      return {
        authorId: assertUserId(entry.authorId, 'Prior authorId'),
        subject: assertNonEmptyString(entry.subject, 'Prior subject'),
        mrId: assertUserId(entry.mrId, 'Prior mrId'),
        noteId: assertUserId(entry.noteId, `Evidence priorObserved ${label} noteId`),
        contentHash: assertHex(entry.contentHash, HEX_64, `Evidence priorObserved ${label} contentHash`),
      };
    });
  };
  return {
    complete: true,
    approvals: parseList(priorObserved.approvals, 'approvals'),
    revocations: parseList(priorObserved.revocations, 'revocations'),
  };
}

// Persist the full authenticated note identity/content, not candidate text.
export function evidenceNoteContentHash(note) {
  return createHash('sha256').update(JSON.stringify([note.noteId, note.authorId, note.body, note.createdAtUtc, note.edited, note.bot]), 'utf8').digest('hex');
}
function latestApprovals({ notes, policyAllowlist, authorId, priorObserved, subject, mrId }) {
  const barriers = new Map();
  const byId = new Map(notes.map(note => [note.noteId, note]));
  const observedIds = new Set();
  for (const [kind, entries] of [['approve', priorObserved.approvals], ['revoke', priorObserved.revocations]]) {
    for (const prior of entries) {
      if (prior.subject !== subject || prior.mrId !== mrId) deny('Prior evidence belongs to a different subject/MR.');
      if (observedIds.has(prior.noteId)) deny('Duplicate prior evidence ID.');
      observedIds.add(prior.noteId);
      const current = byId.get(prior.noteId);
      if (kind === 'revoke' || !current || current.edited || current.authorId !== prior.authorId || current.action !== kind || evidenceNoteContentHash(current) !== prior.contentHash) {
        barriers.set(prior.authorId, Math.max(barriers.get(prior.authorId) ?? 0, prior.noteId));
      }
    }
  }
  const latestByUser = new Map();
  for (const note of notes) {
    if (note.authorId === authorId || note.bot || policyAllowlist.policy.botIds?.includes(note.authorId) || !policyAllowlist.set.has(note.authorId)) continue;
    // Even a newly encountered edited action invalidates older approvals.
    if (note.edited && note.action !== null) barriers.set(note.authorId, Math.max(barriers.get(note.authorId) ?? 0, note.noteId));
    if (note.action === null || note.edited) continue;
    const previous = latestByUser.get(note.authorId);
    if (!previous || note.noteId > previous.noteId) latestByUser.set(note.authorId, note);
  }
  const approverApprovals = new Map();
  for (const [userId, note] of latestByUser) {
    if (note.action === 'approve' && note.noteId > (barriers.get(userId) ?? 0)) approverApprovals.set(userId, note.noteId);
  }
  return { approverApprovals };
}

function assertEligibleApprover(userId, allowlist, roleLabel) {
  if (!allowlist.set.has(userId)) {
    deny(`${roleLabel} user ${userId} is not in the configured owner allowlist.`);
  }
  assertBotExcluded(userId, allowlist.policy, roleLabel);
}

/**
 * Validate human review evidence for one exact subject SHA (schemaVersion 1).
 *
 * Argument contract: `validateReviewEvidence({ evidence, policy, expected })`.
 * - `policy` is an evidence policy as accepted by validateEvidencePolicy
 *   (re-validated here; a malformed or conflicting policy denies).
 * - `expected` is a plain object with exactly: subjectSha (lowercase 40-hex
 *   source SHA under review), authorId (numeric GitLab user ID of the MR
 *   author), mrId (numeric ID of the MR the notes belong to). Callers must
 *   supply the exact reviewed SHA; it is never inferred from the MR head.
 * - `evidence` is a plain object with exactly: schemaVersion (1), mrId,
 *   subjectSha, nativeApproval, notes, discussions, paginationComplete,
 *   priorObserved, observedAtUtc, sourceApiRef.
 * - nativeApproval: plain object with exactly reviewerId (numeric), active
 *   (must be true), observedHeadSha (must equal subjectSha, so a new
 *   revision cannot inherit an older native approval). The reviewer must be
 *   configured, non-bot, and distinct from the MR author.
 * - notes: full note fetch (all pages) of plain objects with exactly
 *   noteId (numeric server note ID), authorId (numeric), body, createdAtUtc,
 *   edited (boolean), bot (boolean). A note authorizes only when its body is
 *   exactly `review-approve <subjectSha>` or `review-revoke <subjectSha>`
 *   (no trimming or extra text). Edited notes never count. Bots, the MR
 *   author, and non-allowlisted users' notes are ignored. Per user, valid
 *   notes are ordered by server note ID and the latest action controls.
 * - discussions: array of plain objects with exactly discussionId,
 *   resolvable (boolean), resolved (boolean). Any unresolved resolvable
 *   discussion blocks authorization.
 * - priorObserved: persisted record with exactly complete (must be true),
 *   approvals, revocations; each entry has exactly noteId, authorId, subject,
 *   mrId and contentHash (lowercase 64-hex). Deleted or edited previously observed approvals and
 *   any previously observed revocations act as invalidation barriers that
 *   require a fresh newer approval. Null or incomplete history denies.
 * - paginationComplete must be true; observedAtUtc/sourceApiRef record the
 *   authenticated observation.
 *
 * Returns a normalized frozen copy of the evidence. Throws
 * EVIDENCE_DENIED on any rejection.
 */
export function validateReviewEvidence({ evidence, policy, expected } = {}) {
  const checkedPolicy = validateEvidencePolicy(policy);
  const reviewerAllowlist = { set: new Set(checkedPolicy.reviewerIds), policy: checkedPolicy };

  assertExpectedIdentityFields(expected, ['subjectSha', 'authorId', 'mrId'], 'Review evidence expected identities');
  const subjectSha = assertHex(expected.subjectSha, HEX_40, 'Review expected.subjectSha');
  const authorId = assertUserId(expected.authorId, 'Review expected.authorId');
  const expectedMrId = assertUserId(expected.mrId, 'Review expected.mrId');

  assertPlainObject(evidence, 'Review evidence');
  assertExactKeys(evidence, ['schemaVersion', 'mrId', 'subjectSha', 'nativeApproval', 'notes', 'discussions', 'paginationComplete', 'priorObserved', 'observedAtUtc', 'sourceApiRef'], 'Review evidence');
  assertSchemaVersion(evidence.schemaVersion, 'Review evidence');
  assertMatches(assertUserId(evidence.mrId, 'Review evidence.mrId'), expectedMrId, 'Review evidence.mrId');
  assertMatches(assertHex(evidence.subjectSha, HEX_40, 'Review evidence.subjectSha'), subjectSha, 'Review evidence.subjectSha');
  if (evidence.paginationComplete !== true) {
    deny('Review evidence paginationComplete must be true; incomplete pagination denies authority.');
  }
  const observedAtUtc = assertUtcTime(evidence.observedAtUtc, 'Review evidence.observedAtUtc');
  const sourceApiRef = assertNonEmptyString(evidence.sourceApiRef, 'Review evidence.sourceApiRef');

  // Active native MR approval bound to the same exact SHA.
  assertPlainObject(evidence.nativeApproval, 'Review nativeApproval');
  assertExactKeys(evidence.nativeApproval, ['reviewerId', 'active', 'observedHeadSha'], 'Review nativeApproval');
  const nativeReviewerId = assertUserId(evidence.nativeApproval.reviewerId, 'Review nativeApproval.reviewerId');
  if (nativeReviewerId === authorId) {
    deny('Review nativeApproval reviewer is the MR author; self-approval is denied.');
  }
  assertEligibleApprover(nativeReviewerId, reviewerAllowlist, 'Review nativeApproval reviewer');
  if (evidence.nativeApproval.active !== true) {
    deny('Review nativeApproval must be active; inactive or revoked native approval denies authority.');
  }
  assertMatches(assertHex(evidence.nativeApproval.observedHeadSha, HEX_40, 'Review nativeApproval.observedHeadSha'), subjectSha, 'Review nativeApproval.observedHeadSha');

  if (!Array.isArray(evidence.notes)) deny('Review evidence notes must be an array.');
  const notes = evidence.notes.map((note) => normalizeNote(note, subjectSha, 'review-approve', 'review-revoke'));
  const seenNoteIds = new Set();
  for (const note of notes) {
    if (seenNoteIds.has(note.noteId)) deny(`Review evidence repeats note ID ${note.noteId}.`);
    seenNoteIds.add(note.noteId);
  }

  if (!Array.isArray(evidence.discussions)) deny('Review evidence discussions must be an array.');
  const discussions = evidence.discussions.map((discussion) => {
    assertPlainObject(discussion, 'Review discussion');
    assertExactKeys(discussion, ['discussionId', 'resolvable', 'resolved'], 'Review discussion');
    return {
      discussionId: assertNonEmptyString(discussion.discussionId, 'Review discussion.discussionId'),
      resolvable: assertBoolean(discussion.resolvable, 'Review discussion.resolvable'),
      resolved: assertBoolean(discussion.resolved, 'Review discussion.resolved'),
    };
  });
  for (const discussion of discussions) {
    if (discussion.resolvable === true && discussion.resolved !== true) {
      deny(`Review evidence has unresolved resolvable discussion "${discussion.discussionId}"; all such discussions block authorization.`);
    }
  }

  const priorObserved = validatePriorObserved(evidence.priorObserved);
  const { approverApprovals } = latestApprovals({
    notes,
    policyAllowlist: reviewerAllowlist,
    authorId,
    priorObserved,
    subject: subjectSha,
    mrId: expectedMrId,
  });

  // At least one configured reviewer must have a fresh valid approval for
  // the exact subject newer than every barrier (no fallback to older ones).
  if (approverApprovals.size === 0) {
    deny('Review evidence has no valid configured reviewer approval for the exact subject newer than all invalidation barriers.');
  }
  if (!approverApprovals.has(nativeReviewerId)) {
    deny('Native reviewer must also supply the valid exact-subject review approval note.');
  }
  for (const userId of approverApprovals.keys()) {
    assertEligibleApprover(userId, reviewerAllowlist, 'Review approver');
    if (userId === authorId) deny('Review approver is the MR author; self-approval is denied.');
  }

  return deepFreeze({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    mrId: expectedMrId,
    subjectSha,
    nativeApproval: { reviewerId: nativeReviewerId, active: true, observedHeadSha: subjectSha },
    notes: notes.map(({ noteId, authorId: noteAuthorId, body, createdAtUtc, edited, bot }) => ({ noteId, authorId: noteAuthorId, body, createdAtUtc, edited, bot })),
    discussions,
    paginationComplete: true,
    priorObserved,
    observedAtUtc,
    sourceApiRef,
  });
}

/**
 * Validate human release agreements for one exact sealed digest
 * (schemaVersion 1).
 *
 * Argument contract: `validateReleaseAgreements({ evidence, policy, expected })`.
 * - `policy` is an evidence policy as accepted by validateEvidencePolicy
 *   (re-validated here; a malformed or conflicting policy denies).
 * - `expected` is a plain object with exactly: digest (lowercase 64-hex
 *   sealed payload digest being approved), authorId (numeric GitLab user ID
 *   of the release MR author), releaseMrId (numeric ID of the designated
 *   release MR the notes belong to).
 * - `evidence` is a plain object with exactly: schemaVersion (1),
 *   releaseMrId, digest, notes, paginationComplete, priorObserved,
 *   observedAtUtc, sourceApiRef.
 * - notes: full note fetch (all pages) of plain objects with exactly
 *   noteId (numeric server note ID), authorId (numeric), body, createdAtUtc,
 *   edited (boolean), bot (boolean). A note counts only when its body is
 *   exactly `release-approve <digest>` or `release-revoke <digest>` (no
 *   trimming or extra text). Edited notes never count. Bots and
 *   non-allowlisted users' notes are ignored. The release author may count. Each approval is
 *   a new unedited note; a fresh note is required after a revocation. Per
 *   user, valid notes are ordered by server note ID and the latest action
 *   controls.
 * - Three distinct configured, non-bot developers from policy.releaserIds
 *   must each have a fresh valid approval for the exact digest newer than
 *   every invalidation barrier (previously observed deletions/edits and
 *   revocations). There is no fallback to an older approval.
 * - priorObserved has the same shape and barrier rules as review evidence;
 *   null or incomplete history denies.
 * - paginationComplete must be true; observedAtUtc/sourceApiRef record the
 *   authenticated observation.
 *
 * Returns a normalized frozen copy of the evidence. Throws
 * EVIDENCE_DENIED on any rejection.
 */
export function validateReleaseAgreements({ evidence, policy, expected } = {}) {
  const checkedPolicy = validateEvidencePolicy(policy);
  const releaserAllowlist = { set: new Set(checkedPolicy.releaserIds), policy: checkedPolicy };

  assertExpectedIdentityFields(expected, ['digest', 'authorId', 'releaseMrId'], 'Release agreements expected identities');
  const digest = assertHex(expected.digest, HEX_64, 'Release expected.digest');
  const authorId = assertUserId(expected.authorId, 'Release expected.authorId');
  const expectedReleaseMrId = assertUserId(expected.releaseMrId, 'Release expected.releaseMrId');

  assertPlainObject(evidence, 'Release evidence');
  assertExactKeys(evidence, ['schemaVersion', 'releaseMrId', 'digest', 'notes', 'paginationComplete', 'priorObserved', 'observedAtUtc', 'sourceApiRef'], 'Release evidence');
  assertSchemaVersion(evidence.schemaVersion, 'Release evidence');
  assertMatches(assertUserId(evidence.releaseMrId, 'Release evidence.releaseMrId'), expectedReleaseMrId, 'Release evidence.releaseMrId');
  assertMatches(assertHex(evidence.digest, HEX_64, 'Release evidence.digest'), digest, 'Release evidence.digest');
  if (evidence.paginationComplete !== true) {
    deny('Release evidence paginationComplete must be true; incomplete pagination denies authority.');
  }
  const observedAtUtc = assertUtcTime(evidence.observedAtUtc, 'Release evidence.observedAtUtc');
  const sourceApiRef = assertNonEmptyString(evidence.sourceApiRef, 'Release evidence.sourceApiRef');

  if (!Array.isArray(evidence.notes)) deny('Release evidence notes must be an array.');
  const notes = evidence.notes.map((note) => normalizeNote(note, digest, 'release-approve', 'release-revoke'));
  const seenNoteIds = new Set();
  for (const note of notes) {
    if (seenNoteIds.has(note.noteId)) deny(`Release evidence repeats note ID ${note.noteId}.`);
    seenNoteIds.add(note.noteId);
  }

  const priorObserved = validatePriorObserved(evidence.priorObserved);
  const { approverApprovals } = latestApprovals({
    notes,
    policyAllowlist: releaserAllowlist,
    authorId: null,
    priorObserved,
    subject: digest,
    mrId: expectedReleaseMrId,
  });

  if (approverApprovals.size !== 3) {
    deny(`Release agreements require exactly three distinct configured developers with fresh approvals; found ${approverApprovals.size}.`);
  }
  for (const userId of approverApprovals.keys()) {
    assertEligibleApprover(userId, releaserAllowlist, 'Release approver');
  }

  return deepFreeze({
    schemaVersion: EVIDENCE_SCHEMA_VERSION,
    releaseMrId: expectedReleaseMrId,
    digest,
    notes: notes.map(({ noteId, authorId: noteAuthorId, body, createdAtUtc, edited, bot }) => ({ noteId, authorId: noteAuthorId, body, createdAtUtc, edited, bot })),
    paginationComplete: true,
    priorObserved,
    observedAtUtc,
    sourceApiRef,
  });
}
