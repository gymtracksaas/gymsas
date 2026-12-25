// Read-only GitLab human-evidence collector (MR04, plan sequence MR04).
//
// Maps authenticated GitLab API observations to the MR03 contracts in
// scripts/delivery/evidence-contract.mjs. Performs no network access on
// import, triggers no CI, and grants no authority by itself: it returns a
// decision envelope plus an observation update. The caller must durably
// commit the observation update (MR06 owns atomic persistence) and recheck
// current evidence before any privileged operation.
//
// Transport contract (sibling split 1): `client.get(path, query)` resolves
// to `{ body, headers, url }` with lowercase response-header keys. Only
// relative service paths are requested; credentials are owned by the
// trusted caller and never appear in provenance.
//
// Endpoints used (official GitLab REST API, docs.gitlab.com/api):
// - GET projects/:id/merge_requests/:iid — MR identity/head/author
// - GET projects/:id/approvals — project approval config
//   (`reset_approvals_on_push` gates native-approval SHA provenance)
// - GET projects/:id/merge_requests/:iid/approvals — native approvals
// - GET projects/:id/merge_requests/:iid/notes — root notes (paginated)
// - GET projects/:id/merge_requests/:iid/discussions — threads (paginated)
// Notes with type DiscussionNote/DiffNote are not returned by the Notes
// API; their bodies are recovered from the Discussions API so a thread
// reply cannot hide an approval. Full endpoint/field provenance is in
// fixtures/evidence-collection/gitlab/README.md.
//
// Capability gaps (fail closed, never guessed):
// - Native approvals expose no approved-SHA field. `observedHeadSha` is
//   the MR head observed during collection; it is sound only when
//   `reset_approvals_on_push` is true, because GitLab then resets
//   approvals on push. With resets disabled the approval may predate the
//   current head, so collection denies.
// - No atomic merge guarantee: the head is read before and after
//   collection. A push after the second read is a residual race a later
//   privileged caller must recheck.
// - An unseen deleted approval cannot be detected; history completeness
//   is decided by trusted `priorObserved`, never by this fetch alone.

import {
  evidenceNoteContentHash,
  validateEvidencePolicy,
  validateReleaseAgreements,
  validateReviewEvidence,
} from './evidence-contract.mjs';

const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const UTC_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z$/;

const DEFAULT_PER_PAGE = 100;
const DEFAULT_MAX_PAGES = 100;

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function isPositiveInt(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1;
}

function isUtcTime(value) {
  return typeof value === 'string' && UTC_TIME.test(value) && !Number.isNaN(Date.parse(value));
}

function denyEnvelope(code, message, { provenance = {}, observationUpdate = null } = {}) {
  return {
    accepted: false,
    evidence: null,
    reason: { code, message },
    provenance,
    observationUpdate,
  };
}

// Parse Link header rel="next" URLs for a page number fallback. The
// trusted transport never follows links across origins; only a `page`
// query value is extracted here.
function pageFromLinkHeader(link) {
  if (typeof link !== 'string' || link.length === 0) return null;
  for (const part of link.split(',')) {
    const match = /^<([^>]+)>\s*;\s*rel="([^"]+)"/.exec(part.trimStart());
    if (!match || match[2] !== 'next') continue;
    try {
      const url = new URL(match[1]);
      const page = Number(url.searchParams.get('page'));
      if (Number.isSafeInteger(page) && page >= 1) return page;
    } catch {
      return null;
    }
    return null;
  }
  return null;
}

function parseHeaderPage(value) {
  if (value === undefined || value === null || value === '') return { present: false };
  if (typeof value === 'number') {
    return Number.isSafeInteger(value) && value >= 0
      ? { present: true, value }
      : { invalid: true };
  }
  if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) return { invalid: true };
  return Number.isSafeInteger(Number(value))
    ? { present: true, value: Number(value) } : { invalid: true };
}

// Fetch all pages of a list endpoint. Returns { items } on complete
// pagination, or { error: { code, message } } with observationUpdate
// always null (partial pages never advertise complete history).
async function fetchAllPages({ client, path, extraQuery = {}, perPage, maxPages, label }) {
  const items = [];
  const seenPages = new Set();
  let page = 1;
  let pagesFetched = 0;
  while (true) {
    if (seenPages.has(page)) {
      return { error: { code: 'PAGINATION_CYCLE', message: `${label} pagination repeated page ${page}.` } };
    }
    if (pagesFetched >= maxPages) {
      return { error: { code: 'PAGINATION_INCOMPLETE', message: `${label} pagination exceeded the page limit.` } };
    }
    seenPages.add(page);
    let response;
    try {
      response = await client.get(path, { page, per_page: perPage, ...extraQuery });
    } catch {
      return { error: { code: 'FETCH_FAILED', message: `${label} request failed.` } };
    }
    pagesFetched += 1;
    const { body, headers } = response ?? {};
    if (!Array.isArray(body)) {
      return { error: { code: 'MALFORMED_RESPONSE', message: `${label} page ${page} was not an array.` } };
    }
    const hdrs = isPlainObject(headers) ? headers : {};
    const next = parseHeaderPage(hdrs['x-next-page']);
    const total = parseHeaderPage(hdrs['x-total-pages']);
    const current = parseHeaderPage(hdrs['x-page']);
    if (next.invalid || total.invalid || current.invalid) {
      return { error: { code: 'MALFORMED_RESPONSE', message: `${label} pagination headers were malformed.` } };
    }
    if (current.present && current.value !== page) {
      return { error: { code: 'MALFORMED_RESPONSE', message: `${label} returned page ${current.value} instead of page ${page}.` } };
    }
    if (total.present && (total.value < page || total.value === 0)) {
      return { error: { code: 'PAGINATION_INCOMPLETE', message: `${label} reported no pages.` } };
    }
    for (const item of body) items.push(item);
    let nextPage = null;
    if (next.present) nextPage = next.value; // 0 or "" means last page
    else if (total.present) nextPage = page < total.value ? page + 1 : 0;
    else {
      const linked = pageFromLinkHeader(hdrs.link);
      nextPage = linked ?? (body.length < perPage ? 0 : null);
    }
    if (nextPage === null || nextPage === undefined ||
        (total.present && ((page < total.value && nextPage !== page + 1) ||
                           (page === total.value && nextPage !== 0)))) {
      return { error: { code: 'PAGINATION_INCOMPLETE', message: `${label} pagination completeness was ambiguous.` } };
    }
    if (nextPage === 0) break;
    if (typeof nextPage !== 'number' || !Number.isSafeInteger(nextPage) || nextPage !== page + 1) {
      return { error: { code: 'PAGINATION_CYCLE', message: `${label} pagination did not advance.` } };
    }
    page = nextPage;
  }
  return { items };
}

async function fetchOne({ client, path, label }) {
  try {
    const response = await client.get(path);
    return { body: response?.body };
  } catch {
    return { error: { code: 'FETCH_FAILED', message: `${label} request failed.` } };
  }
}

function validateMrIdentity(body, { projectId, mrIid, expectedMrId, expectedAuthorId, label }) {
  if (!isPlainObject(body)) {
    return { error: { code: 'MALFORMED_RESPONSE', message: `${label} was not an object.` } };
  }
  if (!isPositiveInt(body.id) || !isPositiveInt(body.iid) || !isPositiveInt(body.project_id)) {
    return { error: { code: 'MALFORMED_RESPONSE', message: `${label} identity fields were malformed.` } };
  }
  if (!(body.iid === mrIid && body.project_id === projectId && body.id === expectedMrId)) {
    return { error: { code: 'IDENTITY_MISMATCH', message: `${label} does not match the trusted project/MR identity.` } };
  }
  const author = body.author;
  if (!isPlainObject(author) || !isPositiveInt(author.id)) {
    return { error: { code: 'MALFORMED_RESPONSE', message: `${label} author was malformed.` } };
  }
  if (author.id !== expectedAuthorId) {
    return { error: { code: 'IDENTITY_MISMATCH', message: `${label} author does not match the trusted author.` } };
  }
  if (author.bot !== undefined && typeof author.bot !== 'boolean') {
    return { error: { code: 'MALFORMED_RESPONSE', message: `${label} author bot flag was malformed.` } };
  }
  if (typeof body.sha !== 'string' || !HEX_40.test(body.sha)) {
    return { error: { code: 'MALFORMED_RESPONSE', message: `${label} head SHA was malformed.` } };
  }
  if (body.state !== 'opened') {
    return { error: { code: 'MR_STATE', message: `${label} must be opened.` } };
  }
  return { value: { mrId: body.id, headSha: body.sha, authorId: author.id } };
}

// Map one raw GitLab note to the MR03 note shape. Returns null when the
// note is not an action for this subject (still a valid note record).
// Throws a plain object { code, message } on malformed/ambiguous input.
function mapRawNote(raw, { projectId, mrIid, botIds, subject, prefixes }) {
  if (!isPlainObject(raw)) throw { code: 'MALFORMED_RESPONSE', message: 'A note was not an object.' };
  if (!isPositiveInt(raw.id)) throw { code: 'MALFORMED_RESPONSE', message: 'A note had a malformed server ID.' };
  if (!isPlainObject(raw.author) || !isPositiveInt(raw.author.id)) {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} had a malformed author.` };
  }
  if (raw.project_id !== projectId) {
    throw { code: 'IDENTITY_MISMATCH', message: `Note ${raw.id} belongs to a different project.` };
  }
  if (raw.noteable_type !== undefined && raw.noteable_type !== 'MergeRequest') {
    throw { code: 'IDENTITY_MISMATCH', message: `Note ${raw.id} is not bound to a merge request.` };
  }
  if (raw.noteable_type === undefined) {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} omitted its noteable type.` };
  }
  if (raw.noteable_iid !== undefined && raw.noteable_iid !== null && raw.noteable_iid !== mrIid) {
    throw { code: 'IDENTITY_MISMATCH', message: `Note ${raw.id} belongs to a different merge request.` };
  }
  if (typeof raw.body !== 'string') {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} body was malformed.` };
  }
  if (!isUtcTime(raw.created_at) || !isUtcTime(raw.updated_at)) {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} timestamps were malformed.` };
  }
  if (Date.parse(raw.updated_at) < Date.parse(raw.created_at)) {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} was updated before it was created.` };
  }
  if (raw.system !== undefined && typeof raw.system !== 'boolean') {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} system flag was malformed.` };
  }
  if (raw.author.bot !== undefined && typeof raw.author.bot !== 'boolean') {
    throw { code: 'MALFORMED_RESPONSE', message: `Note ${raw.id} author bot flag was malformed.` };
  }
  const authorId = raw.author.id;
  const bot =
    raw.system === true ||
    (botIds !== null && botIds.includes(authorId)) ||
    raw.author.bot === true;
  const note = {
    noteId: raw.id,
    authorId,
    body: raw.body,
    createdAtUtc: raw.created_at,
    edited: raw.updated_at !== raw.created_at,
    bot,
  };
  let action = null;
  if (raw.body === `${prefixes.approve} ${subject}`) action = 'approve';
  if (raw.body === `${prefixes.revoke} ${subject}`) action = 'revoke';
  return { note, action };
}

function mapDiscussion(discussion) {
  if (!isPlainObject(discussion) || typeof discussion.id !== 'string' || discussion.id.length === 0) {
    throw { code: 'MALFORMED_RESPONSE', message: 'A discussion had a malformed ID.' };
  }
  if (!Array.isArray(discussion.notes) || discussion.notes.length === 0) {
    throw { code: 'MALFORMED_RESPONSE', message: `Discussion ${discussion.id} had no notes.` };
  }
  let resolvable = false;
  let resolved = true;
  for (const note of discussion.notes) {
    if (!isPlainObject(note)) {
      throw { code: 'MALFORMED_RESPONSE', message: `Discussion ${discussion.id} contained a malformed note.` };
    }
    if (note.resolvable === undefined && note.resolved === undefined) continue;
    if (note.resolvable !== undefined && typeof note.resolvable !== 'boolean') {
      throw { code: 'MALFORMED_RESPONSE', message: `Discussion ${discussion.id} resolvable flag was malformed.` };
    }
    if (note.resolved !== undefined && typeof note.resolved !== 'boolean') {
      throw { code: 'MALFORMED_RESPONSE', message: `Discussion ${discussion.id} resolved flag was malformed.` };
    }
    if (note.resolvable === true) {
      resolvable = true;
      if (note.resolved !== true) resolved = false;
    }
  }
  return { discussionId: discussion.id, resolvable, resolved: resolvable ? resolved : false };
}

function validPriorHistory(value) {
  if (!isPlainObject(value) ||
      Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',') !== 'approvals,complete,revocations' ||
      typeof value.complete !== 'boolean') return false;
  const ids = new Set();
  for (const entries of [value.approvals, value.revocations]) {
    if (!Array.isArray(entries)) return false;
    for (const entry of entries) {
      if (!isPlainObject(entry) ||
          Object.keys(entry).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)).join(',') !== 'authorId,contentHash,mrId,noteId,subject' ||
          !isPositiveInt(entry.noteId) || !isPositiveInt(entry.authorId) ||
          !isPositiveInt(entry.mrId) || typeof entry.subject !== 'string' ||
          entry.subject.length === 0 || typeof entry.contentHash !== 'string' ||
          !HEX_64.test(entry.contentHash) || ids.has(entry.noteId)) return false;
      ids.add(entry.noteId);
    }
  }
  return true;
}

// Union prior history with complete current observations. Prior entries
// win per noteId (their hashes preserve deletion/edit barriers); newly
// seen exact-action notes are added with their current content hashes.
// Notes only — subjects/MRs are carried, never rewritten.
function buildObservationUpdate({ priorObserved, mappedNotes, subject, mrId, prefixes }) {
  // A fetch cannot repair missing history or silently discard corrupt barriers.
  if (priorObserved != null && !validPriorHistory(priorObserved)) return null;
  const priorApprovals = priorObserved?.approvals ?? [];
  const priorRevocations = priorObserved?.revocations ?? [];
  const seen = new Set([...priorApprovals, ...priorRevocations].map((e) => e.noteId));
  const approvals = [...priorApprovals];
  const revocations = [...priorRevocations];
  for (const { note, action } of mappedNotes) {
    if (action === null || seen.has(note.noteId)) continue;
    seen.add(note.noteId);
    const entry = {
      noteId: note.noteId,
      authorId: note.authorId,
      subject,
      mrId,
      contentHash: evidenceNoteContentHash(note),
    };
    if (action === 'approve') approvals.push(entry);
    else revocations.push(entry);
  }
  return { complete: priorObserved?.complete === true, approvals, revocations };
}

function parseLimits(limits) {
  if (limits === undefined) return { perPage: DEFAULT_PER_PAGE, maxPages: DEFAULT_MAX_PAGES };
  if (!isPlainObject(limits)) return null;
  if (Object.keys(limits).some((key) => !['perPage', 'maxPages'].includes(key))) return null;
  const perPage = limits.perPage ?? DEFAULT_PER_PAGE;
  const maxPages = limits.maxPages ?? DEFAULT_MAX_PAGES;
  if (!isPositiveInt(perPage) || perPage > 100) return null;
  if (!isPositiveInt(maxPages) || maxPages > 1000) return null;
  return { perPage, maxPages };
}

/**
 * Collect GitLab human evidence for one MR.
 *
 * Arguments:
 * - client: trusted transport with `get(path, query)` (split 1). No
 *   credentials or network configuration originate here.
 * - projectId, mrIid: trusted numeric project ID and MR IID.
 * - kind: 'review' (exact-SHA independent review) or 'release'
 *   (three-human exact-digest agreements).
 * - expected: trusted MR03 shapes — review { subjectSha, authorId, mrId }
 *   or release { digest, authorId, releaseMrId }. Compared against
 *   service identity; service facts never fill missing expected values.
 * - policy: MR03 evidence policy; bot classification comes from
 *   policy.botIds (plus service `system`/`author.bot` attestation).
 * - priorObserved: trusted persisted history in the MR03 shape
 *   ({ complete, approvals, revocations }) or null/incomplete, which
 *   denies permission. Trusted first-use initialization is the explicit
 *   caller-supplied empty record { complete: true, approvals: [],
 *   revocations: [] }; a completed fetch never synthesizes it.
 * - now: trusted observation time (valid UTC string).
 * - limits: optional { perPage (1..100), maxPages (1..1000) }.
 *
 * Returns a decision envelope { accepted, evidence, reason, provenance,
 * observationUpdate }. `evidence` is the frozen MR03-normalized record on
 * acceptance, null on denial. `observationUpdate` is the union history on
 * complete fetch (including on evidence denial) and null when the fetch
 * itself failed or was partial. This envelope grants no authority.
 */
export async function collectGitLabEvidence({
  client,
  projectId,
  mrIid,
  kind,
  expected,
  policy,
  priorObserved,
  now,
  limits,
} = {}) {
  const baseProvenance = { kind, projectId, mrIid, sourceApiRef: 'gitlab merge_request collect' };
  // Argument validation denies without any fetch.
  if (!isPlainObject(client) || typeof client.get !== 'function') {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector requires a read-only client with get().', { provenance: baseProvenance });
  }
  if (!isPositiveInt(projectId) || !isPositiveInt(mrIid)) {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector requires numeric projectId and mrIid.', { provenance: baseProvenance });
  }
  if (kind !== 'review' && kind !== 'release') {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector kind must be review or release.', { provenance: baseProvenance });
  }
  if (!isUtcTime(now)) {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector requires a trusted UTC now.', { provenance: baseProvenance });
  }
  const bound = parseLimits(limits);
  if (bound === null) {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector limits must be perPage 1..100 and maxPages 1..1000.', { provenance: baseProvenance });
  }
  if (!isPlainObject(expected)) {
    return denyEnvelope('INVALID_ARGUMENTS', 'Collector requires trusted expected identities.', { provenance: baseProvenance });
  }

  let checkedPolicy;
  try {
    checkedPolicy = validateEvidencePolicy(policy);
  } catch (error) {
    return denyEnvelope('POLICY_INVALID', 'Evidence policy was rejected.', { provenance: baseProvenance });
  }

  const isReview = kind === 'review';
  const subject = isReview ? expected.subjectSha : expected.digest;
  const expectedMrId = isReview ? expected.mrId : expected.releaseMrId;
  const subjectPattern = isReview ? HEX_40 : HEX_64;
  if (typeof subject !== 'string' || !subjectPattern.test(subject) ||
      !isPositiveInt(expected.authorId) || !isPositiveInt(expectedMrId)) {
    return denyEnvelope('INVALID_ARGUMENTS', 'Expected subject/author/MR identities were malformed.', { provenance: baseProvenance });
  }
  const prefixes = isReview
    ? { approve: 'review-approve', revoke: 'review-revoke' }
    : { approve: 'release-approve', revoke: 'release-revoke' };
  const mrId = expectedMrId;
  const authorId = expected.authorId;

  const mrPath = `/projects/${projectId}/merge_requests/${mrIid}`;
  const notesPath = `${mrPath}/notes`;
  const discussionsPath = `${mrPath}/discussions`;
  const sourceApiRef = `gitlab:v4 project ${projectId} MR !${mrIid} ${kind}`;

  // MR identity before collection.
  const before = await fetchOne({ client, path: mrPath, label: 'Merge request identity' });
  if (before.error) return denyEnvelope(before.error.code, before.error.message, { provenance: baseProvenance });
  const beforeIdentity = validateMrIdentity(before.body, {
    projectId, mrIid, expectedMrId: mrId, expectedAuthorId: authorId, label: 'Merge request identity',
  });
  if (beforeIdentity.error) {
    return denyEnvelope(beforeIdentity.error.code, beforeIdentity.error.message, { provenance: baseProvenance });
  }
  const headBefore = beforeIdentity.value.headSha;

  // Both review and release actions can appear in discussion replies.
  const notesPage = await fetchAllPages({
    client, path: notesPath, extraQuery: { activity_filter: 'all_notes' },
    perPage: bound.perPage, maxPages: bound.maxPages, label: 'Notes',
  });
  if (notesPage.error) return denyEnvelope(notesPage.error.code, notesPage.error.message, { provenance: baseProvenance });

  let discussionsItems = [];
  {
    const discussionsPage = await fetchAllPages({
      client, path: discussionsPath, extraQuery: {},
      perPage: bound.perPage, maxPages: bound.maxPages, label: 'Discussions',
    });
    if (discussionsPage.error) return denyEnvelope(discussionsPage.error.code, discussionsPage.error.message, { provenance: baseProvenance });
    discussionsItems = discussionsPage.items;
  }

  // Map notes from both payloads (DiscussionNote/DiffNote bodies live
  // only in the Discussions API) and merge by server note ID.
  const mappedById = new Map();
  const addMapped = (raw) => {
    const { note, action } = mapRawNote(raw, {
      projectId, mrIid, botIds: checkedPolicy.botIds, subject, prefixes,
    });
    const existing = mappedById.get(note.noteId);
    if (existing && JSON.stringify(existing.note) !== JSON.stringify(note)) {
      throw { code: 'MALFORMED_RESPONSE', message: `Note ${note.noteId} was ambiguous across note sources.` };
    }
    if (!existing) mappedById.set(note.noteId, { note, action });
  };
  let discussions;
  try {
    for (const raw of notesPage.items) addMapped(raw);
    discussions = [];
    for (const discussion of discussionsItems) {
      discussions.push(mapDiscussion(discussion));
      for (const raw of discussion.notes) addMapped(raw);
    }
  } catch (thrown) {
    if (thrown && typeof thrown === 'object' && typeof thrown.code === 'string') {
      return denyEnvelope(thrown.code, thrown.message, { provenance: baseProvenance });
    }
    return denyEnvelope('MALFORMED_RESPONSE', 'Merge request discussions were malformed.', { provenance: baseProvenance });
  }
  const mappedNotes = [...mappedById.values()];
  const notes = mappedNotes.map(({ note }) => note);

  // MR identity after collection: a changed head denies the decision.
  const after = await fetchOne({ client, path: mrPath, label: 'Merge request identity (recheck)' });
  if (after.error) return denyEnvelope(after.error.code, after.error.message, { provenance: baseProvenance });
  const afterIdentity = validateMrIdentity(after.body, {
    projectId, mrIid, expectedMrId: mrId, expectedAuthorId: authorId, label: 'Merge request identity (recheck)',
  });
  if (afterIdentity.error) {
    return denyEnvelope(afterIdentity.error.code, afterIdentity.error.message, { provenance: baseProvenance });
  }
  const headAfter = afterIdentity.value.headSha;
  const provenance = {
    ...baseProvenance,
    sourceApiRef,
    observedAtUtc: now,
    // Caller-supplied observation timestamp, not a measured duration.
    mrId,
    headShaBefore: headBefore,
    headShaAfter: headAfter,
    observedHeadSha: isReview ? headAfter : null,
    // Residual race: a push after the final identity read is invisible
    // to this collection; callers must recheck before any privileged op.
    residualRace: 'No atomic merge guarantee: head rechecked before/after collection only.',
  };

  // Fetch is complete: an observation update is always available from
  // here, even when validation or identity checks deny permission.
  const observationUpdate = buildObservationUpdate({ priorObserved, mappedNotes, subject, mrId, prefixes });

  if (headBefore !== headAfter) {
    return denyEnvelope('HEAD_CHANGED', 'Merge request head changed during collection.', { provenance, observationUpdate });
  }
  if (isReview && headAfter !== subject) {
    return denyEnvelope('EVIDENCE_DENIED', 'Merge request head does not match the expected subject SHA.', { provenance, observationUpdate });
  }

  // Native approvals (review only). The approved SHA is unobservable, so
  // resets-on-push true is required. The API still cannot prove atomic binding.
  let nativeCandidates = [];
  if (isReview) {
    const config = await fetchOne({ client, path: `/projects/${projectId}/approvals`, label: 'Project approval configuration' });
    if (config.error) return denyEnvelope(config.error.code, config.error.message, { provenance, observationUpdate });
    if (!isPlainObject(config.body) || typeof config.body.reset_approvals_on_push !== 'boolean') {
      return denyEnvelope('MALFORMED_RESPONSE', 'Project approval configuration was malformed.', { provenance, observationUpdate });
    }
    if (config.body.reset_approvals_on_push !== true) {
      return denyEnvelope(
        'NATIVE_APPROVAL_SHA_UNPROVABLE',
        'Approvals are not reset on push; the native approval SHA cannot be proven.',
        { provenance, observationUpdate },
      );
    }
    const approvals = await fetchOne({ client, path: `${mrPath}/approvals`, label: 'Native approvals' });
    if (approvals.error) return denyEnvelope(approvals.error.code, approvals.error.message, { provenance, observationUpdate });
    const body = approvals.body;
    if (!isPlainObject(body) || !Array.isArray(body.approved_by)) {
      return denyEnvelope('MALFORMED_RESPONSE', 'Native approvals response was malformed.', { provenance, observationUpdate });
    }
    if (body.project_id !== undefined && body.project_id !== projectId) {
      return denyEnvelope('IDENTITY_MISMATCH', 'Native approvals belong to a different project.', { provenance, observationUpdate });
    }
    if (body.approved !== undefined && typeof body.approved !== 'boolean') {
      return denyEnvelope('MALFORMED_RESPONSE', 'Native approvals response was malformed.', { provenance, observationUpdate });
    }
    for (const entry of body.approved_by) {
      if (!isPlainObject(entry) || !isPlainObject(entry.user) || !isPositiveInt(entry.user.id)) {
        return denyEnvelope('MALFORMED_RESPONSE', 'A native approver identity was malformed.', { provenance, observationUpdate });
      }
      if (entry.approved_at !== undefined && !isUtcTime(entry.approved_at)) {
        return denyEnvelope('MALFORMED_RESPONSE', 'A native approval timestamp was malformed.', { provenance, observationUpdate });
      }
      nativeCandidates.push(entry.user.id);
    }
    if (nativeCandidates.length === 0) {
      return denyEnvelope('NATIVE_APPROVAL_MISSING', 'No active native approval was observed.', { provenance, observationUpdate });
    }
  }

  // Approval reads are also part of collection. A push during those reads
  // must invalidate this observation, rather than inheriting the earlier head.
  const final = await fetchOne({ client, path: mrPath, label: 'Final merge request identity' });
  if (final.error) return denyEnvelope(final.error.code, final.error.message, { provenance, observationUpdate });
  const finalIdentity = validateMrIdentity(final.body, {
    projectId, mrIid, expectedMrId: mrId, expectedAuthorId: authorId, label: 'Final merge request identity',
  });
  if (finalIdentity.error) return denyEnvelope(finalIdentity.error.code, finalIdentity.error.message, { provenance, observationUpdate });
  if (finalIdentity.value.headSha !== headAfter) {
    return denyEnvelope('HEAD_CHANGED', 'Merge request head changed during approval collection.', { provenance, observationUpdate });
  }

  try {
    if (isReview) {
      let lastError = null;
      for (const reviewerId of nativeCandidates) {
        try {
          const evidence = validateReviewEvidence({
            evidence: {
              schemaVersion: 1,
              mrId,
              subjectSha: subject,
              nativeApproval: { reviewerId, active: true, observedHeadSha: headAfter },
              notes,
              discussions,
              paginationComplete: true,
              priorObserved,
              observedAtUtc: now,
              sourceApiRef,
            },
            policy,
            expected: { subjectSha: subject, authorId, mrId },
          });
          return {
            accepted: true,
            evidence,
            reason: null,
            provenance: { ...provenance, nativeReviewerId: reviewerId },
            observationUpdate,
          };
        } catch (error) {
          lastError = error;
        }
      }
      return denyEnvelope('EVIDENCE_DENIED', sanitizeValidatorMessage(lastError), { provenance, observationUpdate });
    }
    const evidence = validateReleaseAgreements({
      evidence: {
        schemaVersion: 1,
        releaseMrId: mrId,
        digest: subject,
        notes,
        paginationComplete: true,
        priorObserved,
        observedAtUtc: now,
        sourceApiRef,
      },
      policy,
      expected: { digest: subject, authorId, releaseMrId: mrId },
    });
    return { accepted: true, evidence, reason: null, provenance, observationUpdate };
  } catch (error) {
    return denyEnvelope('EVIDENCE_DENIED', sanitizeValidatorMessage(error), { provenance, observationUpdate });
  }
}

function sanitizeValidatorMessage(error) {
  // Validator messages are bounded contract denials; keep only the code
  // when the error is not an EVIDENCE_DENIED denial.
  if (error && error.code === 'EVIDENCE_DENIED' && typeof error.message === 'string') {
    return error.message;
  }
  return 'Evidence validation denied authority.';
}
