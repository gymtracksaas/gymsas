// Read-only evidence composition for MR04 (split 4, composition).
//
// This module owns orchestration only. It imports no collector at load time,
// performs no network access on import, executes no candidate code, holds no
// credentials, and grants no authority. The CircleCI and GitLab evidence
// producers (splits 2 and 3) are loaded lazily, or injected in tests, and
// each is invoked with the exact argument shapes defined in the MR04 issue:
//
//   collectCiEvidence({ client, expected, selection, now, limits })
//   collectGitLabEvidence({ client, projectId, mrIid, kind, expected,
//                           policy, priorObserved, now, limits })
//
// The HTTP transport (split 1) is never constructed here: clients arrive
// already built by the trusted caller through `createReadOnlyClient`.
//
// The composition envelope deliberately keeps CI and GitLab decisions
// separate. `accepted` is true only when every requested sub-decision
// accepted and, for GitLab, a non-null `observationUpdate` is present so the
// caller can hand the observation history to the MR06 durable store before
// acting. A denied overall decision still surfaces the GitLab
// `observationUpdate` whenever the producer returned one, so a newly observed
// revoke/edit/delete is never discarded by a denial.
//
// This envelope does not itself grant authority. No merge, migration,
// deployment, CI trigger, or service-setting change is performed here, and
// operational invocation remains blocked on MR05 isolation and MR06 durable
// history (see docs/evidence-collection.md).

export const COMPOSITION_VERSION = 1;

export const REASON_CODES = Object.freeze({
  OK: 'OK',
  INVALID_ARGUMENT: 'INVALID_ARGUMENT',
  COLLECTOR_UNAVAILABLE: 'COLLECTOR_UNAVAILABLE',
  COLLECTOR_ERROR: 'COLLECTOR_ERROR',
  SUBDECISION_DENIED: 'SUBDECISION_DENIED',
  HISTORY_HANDOFF_REQUIRED: 'HISTORY_HANDOFF_REQUIRED',
});

const GITLAB_KINDS = new Set(['review', 'release']);

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function denied(code, message, extra = {}) {
  return { accepted: false, evidence: null, reason: { code, message }, provenance: null, ...extra };
}

function sanitizeReason(reason, fallbackCode, fallbackMessage) {
  // Never echo arbitrary producer text into a diagnostic envelope.
  return { code: fallbackCode, message: fallbackMessage };
}

function sanitizeEnvelope(raw, { stage, fallbackMessage }) {
  if (!isPlainObject(raw) || typeof raw.accepted !== 'boolean') {
    return denied(REASON_CODES.COLLECTOR_ERROR, `${stage} returned a malformed decision envelope.`, {
      observationUpdate: null,
    });
  }
  const reason = raw.accepted
    ? { code: 'OK', message: `${stage} accepted.` }
    : sanitizeReason(raw.reason, REASON_CODES.SUBDECISION_DENIED, fallbackMessage);
  // Evidence is only ever propagated on acceptance. A denial that still
  // carries evidence is sanitized to null so unverified payloads cannot leak
  // into an accepted view.
  const evidence = raw.accepted ? (isPlainObject(raw.evidence) ? raw.evidence : null) : null;
  if (raw.accepted && evidence === null) {
    return denied(REASON_CODES.COLLECTOR_ERROR, `${stage} reported acceptance without validated evidence.`, {
      observationUpdate: isPlainObject(raw.observationUpdate) ? raw.observationUpdate : null,
      provenance: isPlainObject(raw.provenance) ? raw.provenance : null,
    });
  }
  return {
    accepted: raw.accepted,
    evidence,
    reason,
    provenance: isPlainObject(raw.provenance) ? raw.provenance : null,
    observationUpdate: isPlainObject(raw.observationUpdate) ? raw.observationUpdate : null,
  };
}

function assertClient(client, label) {
  if (!client || typeof client !== 'object' || typeof client.get !== 'function') {
    return `${label} must be a read-only client object with a get(path, query) function.`;
  }
  return null;
}

function validateRequest(input) {
  const {
    ciClient,
    ciExpected,
    ciSelection,
    gitlabClient,
    gitlabProjectId,
    gitlabMrIid,
    gitlabKind,
    gitlabExpected,
    gitlabPolicy,
    gitlabPriorObserved,
    now,
    limits,
    collectors,
  } = input;

  const ciRequested = ciClient != null || ciExpected != null || ciSelection != null;
  const gitlabRequested =
    gitlabClient != null ||
    gitlabProjectId != null ||
    gitlabMrIid != null ||
    gitlabExpected != null ||
    gitlabPolicy != null ||
    gitlabPriorObserved != null;

  const errors = [];
  if (!ciRequested && !gitlabRequested) {
    errors.push('At least one evidence request (CircleCI or GitLab) must be supplied.');
  }
  if (ciRequested) {
    const clientError = ciClient == null ? 'ciClient is required when CircleCI evidence is requested.' : assertClient(ciClient, 'ciClient');
    if (clientError) errors.push(clientError);
    if (ciExpected == null) errors.push('ciExpected is required when CircleCI evidence is requested.');
    else if (!isPlainObject(ciExpected)) errors.push('ciExpected must be a plain object.');
    if (ciSelection == null) errors.push('ciSelection is required when CircleCI evidence is requested.');
    else if (!isPlainObject(ciSelection)) errors.push('ciSelection must be a plain object.');
  }
  if (gitlabRequested) {
    const clientError = gitlabClient == null ? 'gitlabClient is required when GitLab evidence is requested.' : assertClient(gitlabClient, 'gitlabClient');
    if (clientError) errors.push(clientError);
    if (gitlabProjectId == null) errors.push('gitlabProjectId is required when GitLab evidence is requested.');
    if (gitlabMrIid == null) errors.push('gitlabMrIid is required when GitLab evidence is requested.');
    if (gitlabExpected == null) errors.push('gitlabExpected is required when GitLab evidence is requested.');
    else if (!isPlainObject(gitlabExpected)) errors.push('gitlabExpected must be a plain object.');
    if (gitlabPolicy == null) errors.push('gitlabPolicy is required when GitLab evidence is requested.');
    else if (!isPlainObject(gitlabPolicy)) errors.push('gitlabPolicy must be a plain object.');
    const kind = gitlabKind ?? 'review';
    if (!GITLAB_KINDS.has(kind)) errors.push('gitlabKind must be "review" or "release" when GitLab evidence is requested.');
  }
  if (now !== undefined && typeof now !== 'string' && typeof now !== 'function') {
    errors.push('now must be a UTC timestamp string or a function returning one.');
  }
  if (limits !== undefined && !isPlainObject(limits)) {
    errors.push('limits must be a plain object when supplied.');
  }
  if (isPlainObject(limits) && (Object.keys(limits).some((key) => !['ci', 'gitlab'].includes(key)) ||
      Object.values(limits).some((value) => !isPlainObject(value)))) {
    errors.push('limits must contain only ci and/or gitlab option objects.');
  }
  if (ciRequested && gitlabRequested && (gitlabKind ?? 'review') === 'review' &&
      ciExpected?.appSha !== gitlabExpected?.subjectSha) {
    errors.push('CircleCI and review evidence must describe the same candidate SHA.');
  }
  if (collectors !== undefined && !isPlainObject(collectors)) {
    errors.push('collectors must be a plain object with collectCiEvidence and/or collectGitLabEvidence functions when supplied.');
  }
  if (isPlainObject(collectors)) {
    for (const key of ['collectCiEvidence', 'collectGitLabEvidence']) {
      if (collectors[key] !== undefined && typeof collectors[key] !== 'function') {
        errors.push(`collectors.${key} must be a function.`);
      }
    }
  }
  return { errors, ciRequested, gitlabRequested };
}

async function resolveCollectors(collectors) {
  const resolved = {};
  let unavailable = null;
  if (collectors?.collectCiEvidence) resolved.collectCiEvidence = collectors.collectCiEvidence;
  if (collectors?.collectGitLabEvidence) resolved.collectGitLabEvidence = collectors.collectGitLabEvidence;
  if (!resolved.collectCiEvidence || !resolved.collectGitLabEvidence) {
    try {
      const [circleci, gitlab] = await Promise.all([
        resolved.collectCiEvidence ? Promise.resolve(null) : import('./circleci-collector.mjs'),
        resolved.collectGitLabEvidence ? Promise.resolve(null) : import('./gitlab-collector.mjs'),
      ]);
      if (!resolved.collectCiEvidence) {
        if (typeof circleci?.collectCiEvidence !== 'function') {
          unavailable = 'The CircleCI collector module is unavailable; CI evidence cannot be collected.';
        } else {
          resolved.collectCiEvidence = circleci.collectCiEvidence;
        }
      }
      if (!resolved.collectGitLabEvidence) {
        if (typeof gitlab?.collectGitLabEvidence !== 'function') {
          unavailable = unavailable ?? 'The GitLab collector module is unavailable; GitLab evidence cannot be collected.';
        } else {
          resolved.collectGitLabEvidence = gitlab.collectGitLabEvidence;
        }
      }
    } catch {
      unavailable =
        unavailable ??
        'A required collector module could not be loaded; evidence collection is unavailable without it.';
    }
  }
  return { resolved, unavailable };
}

function resolveNow(now) {
  const value = typeof now === 'function' ? now() : now === undefined ? new Date().toISOString() : now;
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/.test(value) ||
      !Number.isFinite(Date.parse(value))) throw new Error('Invalid observation time');
  return value;
}

/**
 * Collect complete read-only evidence by composing the CircleCI and GitLab
 * collectors. Never performs network access itself; all service access goes
 * through the injected `ciClient` / `gitlabClient` transport objects and the
 * collectors they are handed to.
 *
 * Arguments (all optional in the signature, validated fail-closed):
 * - ciClient: read-only transport client `{ get }` for CircleCI (split 1).
 * - ciExpected: trusted expected identities, passed through as `expected`.
 * - ciSelection: trusted selection (project slug, selected workflow instance),
 *   passed through as `selection`.
 * - gitlabClient: read-only transport client `{ get }` for GitLab.
 * - gitlabProjectId / gitlabMrIid: trusted project/MR identities.
 * - gitlabKind: 'review' (default) or 'release'.
 * - gitlabExpected: trusted expected identities (subject SHA/digest, author, MR).
 * - gitlabPolicy: trusted evidence policy object (validated downstream).
 * - gitlabPriorObserved: trusted complete prior observation history.
 * - now: UTC timestamp string or clock function, forwarded to collectors.
 * - limits: optional { ci: CircleCI limits, gitlab: GitLab limits }, routed per service.
 * - collectors: test/integration override `{ collectCiEvidence?,
 *   collectGitLabEvidence? }`. Missing entries are lazy-loaded from the
 *   sibling modules. Injected collectors must follow the shared decision
 *   envelope contract.
 *
 * Returns a composition decision:
 * `{ accepted, evidence, reason, provenance, observationUpdate, history,
 *    decisions: { ci, gitlab } }`.
 * - `decisions.ci` / `decisions.gitlab` hold each producer envelope verbatim
 *   (sanitized), or null when that kind was not requested.
 * - `evidence` is `{ ci, gitlab }` only when the overall decision accepts;
 *   otherwise null.
 * - `reason` is always `{ code, message }` with a bounded stable code.
 * - `observationUpdate` carries the GitLab producer's update on denial as
 *   well as acceptance, so history survives denial. Null when GitLab was not
 *   requested or the producer returned none.
 * - `history.handoffRequired` is always true and `history.committed` always
 *   false: the caller must durably commit the update via the MR06 protocol
 *   and recheck current evidence before acting. Acceptance alone never
 *   authorizes action.
 */
export async function collectEvidence(input = {}) {
  let startedAtUtc;
  try {
    if (!isPlainObject(input)) throw new Error('Invalid arguments');
    startedAtUtc = resolveNow(input.now);
  } catch {
    return { ...denied(REASON_CODES.INVALID_ARGUMENT, 'Arguments and observation time must be valid.'),
      observationUpdate: null, decisions: { ci: null, gitlab: null },
      history: { handoffRequired: true, committed: false, observationUpdateAvailable: false } };
  }
  const finish = (envelope, requested) => ({
    ...envelope,
    provenance: {
      compositionVersion: COMPOSITION_VERSION,
      requested,
      startedAtUtc,
      // A supplied observation timestamp is not a measured collection duration.
      observedAtUtc: startedAtUtc,
      collectors: 'injected-or-lazy-sibling-modules',
      history: {
        handoffRequired: true,
        committed: false,
        note:
          'The caller must durably commit observationUpdate through the MR06 atomic history protocol and recheck current evidence before acting; this envelope does not grant authority.',
      },
      authority: 'none',
    },
    history: {
      handoffRequired: true,
      committed: false,
      observationUpdateAvailable: envelope.observationUpdate != null,
    },
  });

  const { errors, ciRequested, gitlabRequested } = validateRequest(input);
  const requested = [...(ciRequested ? ['ci'] : []), ...(gitlabRequested ? ['gitlab'] : [])];
  if (errors.length > 0) {
    return finish(
      {
        accepted: false,
        evidence: null,
        reason: { code: REASON_CODES.INVALID_ARGUMENT, message: errors[0] },
        observationUpdate: null,
        decisions: { ci: null, gitlab: null },
      },
      requested,
    );
  }

  const { resolved, unavailable } = await resolveCollectors(input.collectors);
  if (unavailable && ((ciRequested && !resolved.collectCiEvidence) || (gitlabRequested && !resolved.collectGitLabEvidence))) {
    return finish(
      {
        accepted: false,
        evidence: null,
        reason: { code: REASON_CODES.COLLECTOR_UNAVAILABLE, message: unavailable },
        observationUpdate: null,
        decisions: { ci: null, gitlab: null },
      },
      requested,
    );
  }

  const now = startedAtUtc;
  const limits = input.limits;
  const decisions = { ci: null, gitlab: null };

  if (ciRequested) {
    try {
      const raw = await resolved.collectCiEvidence({
        client: input.ciClient,
        expected: input.ciExpected,
        selection: input.ciSelection,
        now,
        limits: limits?.ci,
      });
      decisions.ci = sanitizeEnvelope(raw, {
        stage: 'CircleCI decision',
        fallbackMessage: 'CircleCI evidence was denied.',
      });
    } catch {
      decisions.ci = denied(REASON_CODES.COLLECTOR_ERROR, 'CircleCI collection failed closed.', {
        observationUpdate: null,
      });
    }
  }

  if (gitlabRequested) {
    try {
      const raw = await resolved.collectGitLabEvidence({
        client: input.gitlabClient,
        projectId: input.gitlabProjectId,
        mrIid: input.gitlabMrIid,
        kind: input.gitlabKind ?? 'review',
        expected: input.gitlabExpected,
        policy: input.gitlabPolicy,
        priorObserved: input.gitlabPriorObserved,
        now,
        limits: limits?.gitlab,
      });
      decisions.gitlab = sanitizeEnvelope(raw, {
        stage: 'GitLab decision',
        fallbackMessage: 'GitLab evidence was denied.',
      });
    } catch {
      decisions.gitlab = denied(REASON_CODES.COLLECTOR_ERROR, 'GitLab collection failed closed.', {
        observationUpdate: null,
      });
    }
  }

  // The GitLab observation update is surfaced at the top level even on
  // denial, so revoke/edit/delete observations are never lost.
  const observationUpdate = decisions.gitlab ? decisions.gitlab.observationUpdate : null;

  const deniedStages = [];
  if (decisions.ci && !decisions.ci.accepted) deniedStages.push('ci');
  if (decisions.gitlab && !decisions.gitlab.accepted) deniedStages.push('gitlab');
  if (deniedStages.length > 0) {
    const first = decisions[deniedStages[0]];
    return finish(
      {
        accepted: false,
        evidence: null,
        reason: {
          code: REASON_CODES.SUBDECISION_DENIED,
          message: `Denied by: ${deniedStages.join(', ')}. ${first.reason.message}`,
        },
        observationUpdate,
        decisions,
      },
      requested,
    );
  }

  if (gitlabRequested && observationUpdate?.complete !== true) {
    return finish(
      {
        accepted: false,
        evidence: null,
        reason: {
          code: REASON_CODES.HISTORY_HANDOFF_REQUIRED,
          message:
            'GitLab evidence accepted but no observationUpdate was returned; the caller cannot complete the MR06 history handoff, so authority is denied.',
        },
        observationUpdate: null,
        decisions,
      },
      requested,
    );
  }

  return finish(
    {
      accepted: true,
      evidence: {
        ci: decisions.ci ? decisions.ci.evidence : null,
        gitlab: decisions.gitlab ? decisions.gitlab.evidence : null,
      },
      reason: { code: REASON_CODES.OK, message: 'All requested evidence accepted.' },
      observationUpdate,
      decisions,
    },
    requested,
  );
}
