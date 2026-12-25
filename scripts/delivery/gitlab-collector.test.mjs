import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { evidenceNoteContentHash } from './evidence-contract.mjs';
import { collectGitLabEvidence } from './gitlab-collector.mjs';

// Synthetic fixture identities only (project 880001, author 404,
// reviewers 101-102, releasers 201-203, bot 555). No live calls.
const APP_SHA = 'a'.repeat(40);
const OTHER_SHA = 'd'.repeat(40);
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

const EMPTY_HISTORY = () => ({ complete: true, approvals: [], revocations: [] });

function loadScenario(name) {
  const dir = join(fileURLToPath(new URL('./fixtures/evidence-collection/gitlab/', import.meta.url)));
  return JSON.parse(readFileSync(join(dir, name), 'utf8'));
}

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

// Rebuild an injected transport client from scenario responses.
// Options: mrSequence (array of MR bodies for successive MR fetches),
// fail: map of endpoint key -> error to throw.
function mockClient(responses, { mrSequence, fail = {} } = {}) {
  let mrCount = 0;
  const pageFor = (pages, page) => {
    const entry = pages[page - 1] ?? pages[pages.length - 1];
    return { body: clone(entry.body), headers: { ...entry.headers }, url: 'https://synthetic.fixture/' };
  };
  return {
    calls: [],
    async get(path, query = {}) {
      this.calls.push({ path, query });
      const failKey = Object.keys(fail).find((key) => path.includes(key));
      if (failKey) throw new Error(fail[failKey]);
      if (path === `/projects/${responses.mrBefore.project_id}/approvals`) {
        return { body: clone(responses.projectApprovals), headers: {}, url: 'https://synthetic.fixture/' };
      }
      if (path.endsWith('/approvals')) {
        return { body: clone(responses.approvals), headers: {}, url: 'https://synthetic.fixture/' };
      }
      if (path.endsWith('/notes')) return pageFor(responses.notesPages, query.page ?? 1);
      if (path.endsWith('/discussions')) return pageFor(responses.discussionsPages, query.page ?? 1);
      if (path.includes('/merge_requests/')) {
        const seq = mrSequence ?? [responses.mrBefore, responses.mrAfter];
        const body = seq[Math.min(mrCount, seq.length - 1)];
        mrCount += 1;
        return { body: clone(body), headers: {}, url: 'https://synthetic.fixture/' };
      }
      throw new Error(`unexpected path ${path}`);
    },
  };
}

function reviewInputs(scenario, overrides = {}) {
  const inputs = scenario.inputs;
  return {
    projectId: inputs.projectId,
    mrIid: inputs.mrIid,
    kind: 'review',
    expected: clone(inputs.expected),
    policy: clone(POLICY),
    priorObserved: EMPTY_HISTORY(),
    now: inputs.now,
    ...overrides,
  };
}

function releaseInputs(scenario, overrides = {}) {
  const inputs = scenario.inputs;
  return {
    projectId: inputs.projectId,
    mrIid: inputs.mrIid,
    kind: 'release',
    expected: clone(inputs.expected),
    policy: clone(POLICY),
    priorObserved: EMPTY_HISTORY(),
    now: inputs.now,
    ...overrides,
  };
}

function rawNote(id, authorId, body, { created = '2026-11-09T09:00:00Z', updated, bot = false, projectId = 880001, iid = 4 } = {}) {
  return {
    id,
    body,
    author: { id: authorId, bot },
    created_at: created,
    updated_at: updated ?? created,
    system: false,
    noteable_type: 'MergeRequest',
    noteable_iid: iid,
    project_id: projectId,
  };
}

// ---------- fixture-driven end to end ----------

test('review fixture collects an accepted decision with provenance and update', async () => {
  const scenario = loadScenario('review-valid.json');
  const result = await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
  assert.equal(result.reason, null);
  assert.equal(result.evidence.subjectSha, APP_SHA);
  assert.equal(result.evidence.mrId, 12);
  assert.equal(result.evidence.nativeApproval.reviewerId, 101);
  assert.equal(Object.isFrozen(result.evidence), true);
  assert.equal(result.provenance.headShaBefore, APP_SHA);
  assert.equal(result.provenance.headShaAfter, APP_SHA);
  assert.equal(result.provenance.observedHeadSha, APP_SHA);
  assert.equal(result.observationUpdate.complete, true);
  // Bot note 5002 also carries an exact body, so it is recorded in the
  // update; the validator simply ignores bot notes for authority.
  assert.deepEqual(
    result.observationUpdate.approvals.map((e) => e.noteId),
    [5001, 5002],
  );
});

test('release fixture collects three-human exact-digest acceptance', async () => {
  const scenario = loadScenario('release-valid.json');
  const result = await collectGitLabEvidence({ client: mockClient(scenario.responses), ...releaseInputs(scenario) });
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
  assert.equal(result.evidence.digest, SEALED_DIGEST);
  assert.equal(result.evidence.releaseMrId, 77);
  assert.deepEqual(result.observationUpdate.approvals.map((e) => e.noteId), [7001, 7002, 7003]);
});

// ---------- identity / freshness ----------

test('rejects wrong MR author, wrong MR id, and wrong project', async () => {
  const scenario = loadScenario('review-valid.json');
  const wrongAuthor = await collectGitLabEvidence({
    client: mockClient(scenario.responses),
    ...reviewInputs(scenario, { expected: { subjectSha: APP_SHA, authorId: 999, mrId: 12 } }),
  });
  assert.equal(wrongAuthor.accepted, false);
  assert.equal(wrongAuthor.reason.code, 'IDENTITY_MISMATCH');
  assert.equal(wrongAuthor.observationUpdate, null); // failed before fetch completed
  const wrongMr = await collectGitLabEvidence({
    client: mockClient(scenario.responses),
    ...reviewInputs(scenario, { expected: { subjectSha: APP_SHA, authorId: 404, mrId: 13 } }),
  });
  assert.equal(wrongMr.reason.code, 'IDENTITY_MISMATCH');
});

test('head change during collection denies but preserves the history update', async () => {
  const scenario = loadScenario('review-valid.json');
  const changed = { ...clone(scenario.responses.mrAfter), sha: OTHER_SHA };
  const result = await collectGitLabEvidence({
    client: mockClient(scenario.responses, { mrSequence: [scenario.responses.mrBefore, changed] }),
    ...reviewInputs(scenario),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'HEAD_CHANGED');
  assert.notEqual(result.observationUpdate, null);
  assert.equal(result.observationUpdate.complete, true);
});

test('stale subject (head != expected SHA) denies without inheriting approvals', async () => {
  const scenario = loadScenario('review-valid.json');
  const result = await collectGitLabEvidence({
    client: mockClient(scenario.responses),
    ...reviewInputs(scenario, { expected: { subjectSha: OTHER_SHA, authorId: 404, mrId: 12 } }),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'EVIDENCE_DENIED');
  assert.match(result.reason.message, /does not match/);
  assert.equal(result.evidence, null);
});

test('cross-project note replay denies and advertises no history', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages[0].body[0].project_id = 990001;
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'IDENTITY_MISMATCH');
  assert.equal(result.observationUpdate, null);
});

// ---------- native approval ----------

test('missing native approval denies', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.approvals.approved_by = [];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'NATIVE_APPROVAL_MISSING');
  assert.equal(result.observationUpdate.complete, true);
});

test('resets-on-push disabled makes native approval SHA unprovable', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.projectApprovals.reset_approvals_on_push = false;
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'NATIVE_APPROVAL_SHA_UNPROVABLE');
});

test('native reviewer / note reviewer mismatch denies', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.approvals.approved_by = [
    { user: { id: 102, username: 'fixture-other' }, approved_at: '2026-11-09T09:00:00Z' },
  ];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'EVIDENCE_DENIED');
  assert.match(result.reason.message, /Native reviewer must also/);
  assert.notEqual(result.observationUpdate, null);
});

test('self native approval denies', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.approvals.approved_by = [
    { user: { id: 404, username: 'fixture-author' }, approved_at: '2026-11-09T09:00:00Z' },
  ];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'EVIDENCE_DENIED');
});

// ---------- discussions / notes semantics ----------

test('unresolved resolvable discussion denies', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.discussionsPages[0].body[0].notes[0].resolved = false;
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'EVIDENCE_DENIED');
  assert.match(result.reason.message, /unresolved resolvable discussion/);
  assert.notEqual(result.observationUpdate, null); // history preserved on denial
});

test('resolving a thread does not create an approval', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages[0].body = responses.notesPages[0].body.filter((n) => n.id !== 5001);
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false); // no note approval despite resolved thread
});

test('bot-only approval denies; author and unauthorized notes never count', async () => {
  const scenario = loadScenario('review-valid.json');
  for (const [authorId, label] of [[555, 'bot'], [404, 'author'], [999, 'unauthorized']]) {
    const responses = clone(scenario.responses);
    responses.notesPages[0].body = [
      rawNote(5001, authorId, `review-approve ${APP_SHA}`, { bot: authorId === 555 }),
    ];
    const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
    assert.equal(result.accepted, false, label);
  }
});

test('edited approval note never counts', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages[0].body[0].updated_at = '2026-11-09T09:05:00Z';
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
});

test('exact-body strictness: padded or prefixed approval text does not count', async () => {
  const scenario = loadScenario('review-valid.json');
  for (const body of [` review-approve ${APP_SHA}`, `review-approve ${APP_SHA} `, `review-approve ${APP_SHA} thanks`]) {
    const responses = clone(scenario.responses);
    responses.notesPages[0].body = [rawNote(5001, 101, body)];
    const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
    assert.equal(result.accepted, false, body);
  }
});

test('thread-reply approvals from Discussions are recovered (not hidden)', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  // Remove the root approval; add it as a DiscussionNote reply instead.
  responses.notesPages[0].body = responses.notesPages[0].body.filter((n) => n.id !== 5001);
  responses.discussionsPages[0].body[0].notes[0] = {
    id: 5001,
    type: 'DiscussionNote',
    body: `review-approve ${APP_SHA}`,
    author: { id: 101, bot: false },
    created_at: '2026-11-09T09:00:00Z',
    updated_at: '2026-11-09T09:00:00Z',
    system: false,
    noteable_type: 'MergeRequest',
    project_id: 880001,
    resolvable: true,
    resolved: true,
  };
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
});

// ---------- pagination / fetch failures ----------

test('two-page notes pagination still accepts when complete', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  const [first, botNote] = responses.notesPages[0].body;
  responses.notesPages = [
    { body: [first], headers: { 'x-page': '1', 'x-next-page': '2', 'x-total-pages': '2' } },
    { body: [botNote], headers: { 'x-page': '2', 'x-next-page': '', 'x-total-pages': '2' } },
  ];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
});

test('Link pagination reads only the page number after a malformed entry', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  const [first, botNote] = responses.notesPages[0].body;
  responses.notesPages = [
    {
      body: [first],
      headers: {
        link: [
          '<'.repeat(16_384),
          '<https://elsewhere.invalid/?page=1>; rel="prev"',
          '<https://elsewhere.invalid/unrelated?page=2>; rel="next"',
        ].join(', '),
      },
    },
    { body: [botNote], headers: { 'x-next-page': '0' } },
  ];
  const client = mockClient(responses);
  const result = await collectGitLabEvidence({ client, ...reviewInputs(scenario) });

  assert.equal(result.accepted, true, JSON.stringify(result.reason));
  const notesPath = '/projects/880001/merge_requests/4/notes';
  const notesCalls = client.calls.filter(({ path }) => path === notesPath);
  assert.deepEqual(notesCalls.map(({ query }) => query.page), [1, 2]);
  assert.ok(client.calls.every(({ path }) => path.startsWith('/projects/880001/')));
});

test('cyclic pagination denies with no complete-history advertisement', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages = [
    { body: [], headers: { 'x-page': '1', 'x-next-page': '1', 'x-total-pages': '2' } },
  ];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.ok(['PAGINATION_CYCLE', 'PAGINATION_INCOMPLETE'].includes(result.reason.code));
  assert.equal(result.observationUpdate, null);
});

test('page-limit exhaustion denies as incomplete', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages = [
    { body: [], headers: { 'x-page': '1', 'x-next-page': '2', 'x-total-pages': '99' } },
  ];
  const result = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { limits: { perPage: 100, maxPages: 1 } }),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'PAGINATION_INCOMPLETE');
  assert.equal(result.observationUpdate, null);
});

test('API failure on notes denies with no successful partial result', async () => {
  const scenario = loadScenario('review-valid.json');
  const result = await collectGitLabEvidence({
    client: mockClient(scenario.responses, { fail: { '/notes': 'synthetic 500' } }),
    ...reviewInputs(scenario),
  });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'FETCH_FAILED');
  assert.equal(result.observationUpdate, null);
  assert.equal(result.reason.message.includes('synthetic 500'), false); // sanitized
});

test('malformed note (string author id) denies', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages[0].body[0].author.id = '101';
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'MALFORMED_RESPONSE');
});

// ---------- multi-observation / barrier sequences ----------

function reviewNotes(responses, notes) {
  responses.notesPages = [{ body: notes, headers: { 'x-page': '1', 'x-next-page': '', 'x-total-pages': '1' } }];
  return responses;
}

test('approve -> revoke -> fresh approval above barrier, history carried across restarts', async () => {
  const scenario = loadScenario('review-valid.json');
  const approveNote = rawNote(5001, 101, `review-approve ${APP_SHA}`);
  const revokeNote = rawNote(5002, 101, `review-revoke ${APP_SHA}`, { created: '2026-11-09T09:10:00Z' });

  // Step 1: approve (accept), update records approval.
  let responses = reviewNotes(clone(scenario.responses), [approveNote]);
  const first = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(first.accepted, true, JSON.stringify(first.reason));
  assert.deepEqual(first.observationUpdate.approvals.map((e) => e.noteId), [5001]);
  assert.deepEqual(first.observationUpdate.revocations, []);

  // Step 2 (restart): feed prior history, revoke observed (deny) and
  // the denied decision still exposes the combined update.
  responses = reviewNotes(clone(scenario.responses), [approveNote, revokeNote]);
  const second = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: first.observationUpdate }),
  });
  assert.equal(second.accepted, false);
  assert.deepEqual(second.observationUpdate.approvals.map((e) => e.noteId), [5001]);
  assert.deepEqual(second.observationUpdate.revocations.map((e) => e.noteId), [5002]);

  // Step 3: fresh approval above the barrier accepts again.
  const fresh = rawNote(5003, 101, `review-approve ${APP_SHA}`, { created: '2026-11-09T09:20:00Z' });
  responses = reviewNotes(clone(scenario.responses), [approveNote, revokeNote, fresh]);
  const third = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: second.observationUpdate }),
  });
  assert.equal(third.accepted, true, JSON.stringify(third.reason));
  assert.deepEqual(third.observationUpdate.approvals.map((e) => e.noteId), [5001, 5003]);
});

test('deleted observed approval denies with no fallback to an older approval', async () => {
  const scenario = loadScenario('review-valid.json');
  const approve10 = rawNote(10, 101, `review-approve ${APP_SHA}`);
  let responses = reviewNotes(clone(scenario.responses), [approve10]);
  const first = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(first.accepted, true, JSON.stringify(first.reason));

  // Note 10 disappears (deleted); an older note 5 is not a fallback.
  responses = reviewNotes(clone(scenario.responses), [rawNote(5, 101, `review-approve ${APP_SHA}`)]);
  const second = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: first.observationUpdate }),
  });
  assert.equal(second.accepted, false);
  // Deleted note 10 is retained in the update so the barrier survives.
  assert.equal(second.observationUpdate.approvals.some((e) => e.noteId === 10), true);
});

test('edited observed approval denies with no fallback, then fresh note above barrier accepts', async () => {
  const scenario = loadScenario('review-valid.json');
  const approve10 = rawNote(10, 101, `review-approve ${APP_SHA}`);
  let responses = reviewNotes(clone(scenario.responses), [approve10]);
  const first = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario) });
  assert.equal(first.accepted, true, JSON.stringify(first.reason));

  const edited10 = { ...approve10, updated_at: '2026-11-09T09:15:00Z' };
  responses = reviewNotes(clone(scenario.responses), [
    rawNote(5, 101, `review-approve ${APP_SHA}`),
    edited10,
  ]);
  const second = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: first.observationUpdate }),
  });
  assert.equal(second.accepted, false);

  const fresh = rawNote(11, 101, `review-approve ${APP_SHA}`, { created: '2026-11-09T09:20:00Z' });
  responses = reviewNotes(clone(scenario.responses), [edited10, fresh]);
  const third = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: second.observationUpdate }),
  });
  assert.equal(third.accepted, true, JSON.stringify(third.reason));
});

test('edited observed revocation keeps the barrier; fresh approval above it accepts', async () => {
  const scenario = loadScenario('review-valid.json');
  const priorNote = rawNote(10, 101, `review-revoke ${APP_SHA}`);
  const prior = {
    complete: true,
    approvals: [],
    revocations: [{
      noteId: 10, authorId: 101, subject: APP_SHA, mrId: 12,
      contentHash: evidenceNoteContentHash({
        noteId: 10, authorId: 101, body: `review-revoke ${APP_SHA}`,
        createdAtUtc: '2026-11-09T09:00:00Z', edited: false, bot: false,
      }),
    }],
  };
  // Revocation was edited after observation: barrier must persist.
  const editedRevoke = { ...priorNote, updated_at: '2026-11-09T09:05:00Z' };
  let responses = reviewNotes(clone(scenario.responses), [
    rawNote(5, 101, `review-approve ${APP_SHA}`),
    editedRevoke,
  ]);
  const denied = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: prior }),
  });
  assert.equal(denied.accepted, false);

  const fresh = rawNote(11, 101, `review-approve ${APP_SHA}`, { created: '2026-11-09T09:20:00Z' });
  responses = reviewNotes(clone(scenario.responses), [editedRevoke, fresh]);
  const accepted = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: denied.observationUpdate }),
  });
  assert.equal(accepted.accepted, true, JSON.stringify(accepted.reason));
});

test('deleted observed revocation keeps the barrier (unseen deletion revives nothing)', async () => {
  const scenario = loadScenario('review-valid.json');
  const prior = {
    complete: true,
    approvals: [],
    revocations: [{ noteId: 10, authorId: 101, subject: APP_SHA, mrId: 12, contentHash: 'b'.repeat(64) }],
  };
  // Revocation 10 deleted; older approve 5 must not revive.
  const responses = reviewNotes(clone(scenario.responses), [
    rawNote(5, 101, `review-approve ${APP_SHA}`),
  ]);
  const denied = await collectGitLabEvidence({
    client: mockClient(responses),
    ...reviewInputs(scenario, { priorObserved: prior }),
  });
  assert.equal(denied.accepted, false);
  assert.equal(denied.observationUpdate.revocations.some((e) => e.noteId === 10), true);
});

test('missing or incomplete history denies authority (fetch never auto-initializes)', async () => {
  const scenario = loadScenario('review-valid.json');
  for (const priorObserved of [null, { complete: false, approvals: [], revocations: [] }]) {
    const result = await collectGitLabEvidence({
      client: mockClient(scenario.responses),
      ...reviewInputs(scenario, { priorObserved }),
    });
    assert.equal(result.accepted, false);
    assert.equal(result.reason.code, 'EVIDENCE_DENIED');
    // Fetching current notes cannot repair missing historical observations.
    assert.equal(result.observationUpdate.complete, false);
    const retry = await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { priorObserved: result.observationUpdate }) });
    assert.equal(retry.accepted, false);
    assert.equal(retry.observationUpdate.complete, false);
  }
});

test('trusted first-use empty history is explicit and distinct from a completed fetch', async () => {
  const scenario = loadScenario('review-valid.json');
  const result = await collectGitLabEvidence({
    client: mockClient(scenario.responses),
    ...reviewInputs(scenario, { priorObserved: { complete: true, approvals: [], revocations: [] } }),
  });
  assert.equal(result.accepted, true, JSON.stringify(result.reason));
});

// ---------- release semantics ----------

test('release requires exactly three distinct configured humans', async () => {
  const scenario = loadScenario('release-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages[0].body = responses.notesPages[0].body.slice(0, 2);
  const denied = await collectGitLabEvidence({ client: mockClient(responses), ...releaseInputs(scenario) });
  assert.equal(denied.accepted, false);
  assert.equal(denied.reason.code, 'EVIDENCE_DENIED');
  assert.notEqual(denied.observationUpdate, null);

  // Duplicate person: same author twice still counts once.
  const dup = clone(scenario.responses);
  dup.notesPages[0].body = dup.notesPages[0].body.map((n, i) => (i === 2 ? { ...n, author: { id: 201, bot: false } } : n));
  const deniedDup = await collectGitLabEvidence({ client: mockClient(dup), ...releaseInputs(scenario) });
  assert.equal(deniedDup.accepted, false);
});

test('release wrong digest denies; release author may count but bots may not', async () => {
  const scenario = loadScenario('release-valid.json');
  const wrongDigest = await collectGitLabEvidence({
    client: mockClient(scenario.responses),
    ...releaseInputs(scenario, { expected: { digest: OTHER_DIGEST, authorId: 404, releaseMrId: 77 } }),
  });
  assert.equal(wrongDigest.accepted, false);

  // Bot replaces a releaser slot.
  const botSlot = clone(scenario.responses);
  botSlot.notesPages[0].body[2].author = { id: 555, bot: true };
  const deniedBot = await collectGitLabEvidence({ client: mockClient(botSlot), ...releaseInputs(scenario) });
  assert.equal(deniedBot.accepted, false);

  // Release author (201) counts as one of the three: the MR author
  // itself must be 201 for that to be eligible.
  const authorResponses = clone(scenario.responses);
  authorResponses.mrBefore.author = { id: 201, username: 'fixture-releaser', bot: false };
  authorResponses.mrAfter.author = { id: 201, username: 'fixture-releaser', bot: false };
  const authorCounts = await collectGitLabEvidence({
    client: mockClient(authorResponses),
    ...releaseInputs(scenario, { expected: { digest: SEALED_DIGEST, authorId: 201, releaseMrId: 77 } }),
  });
  assert.equal(authorCounts.accepted, true, JSON.stringify(authorCounts.reason));
});

test('release revocation barrier requires fresh approvals above it', async () => {
  const scenario = loadScenario('release-valid.json');
  const prior = {
    complete: true,
    approvals: [],
    revocations: [{ noteId: 10, authorId: 201, subject: SEALED_DIGEST, mrId: 77, contentHash: 'b'.repeat(64) }],
  };
  // Old approvals (note IDs below barrier) cannot revive.
  const staleResponses = clone(scenario.responses);
  staleResponses.notesPages[0].body = staleResponses.notesPages[0].body.map((n, i) => ({
    ...n, id: 5 + i,
  }));
  const stale = await collectGitLabEvidence({
    client: mockClient(staleResponses),
    ...releaseInputs(scenario, { priorObserved: prior }),
  });
  assert.equal(stale.accepted, false);

  // Fresh approvals above the barrier accept (fixtures already use 7001+).
  const fresh = await collectGitLabEvidence({
    client: mockClient(clone(scenario.responses)),
    ...releaseInputs(scenario, { priorObserved: prior }),
  });
  assert.equal(fresh.accepted, true, JSON.stringify(fresh.reason));
});

// ---------- argument validation ----------

test('invalid kind, policy, now, and limits deny without fetching', async () => {
  const scenario = loadScenario('review-valid.json');
  assert.equal(
    (await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { kind: 'other' }) })).reason.code,
    'INVALID_ARGUMENTS',
  );
  assert.equal(
    (await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { policy: { ...POLICY, botIds: [101] } }) })).reason.code,
    'POLICY_INVALID',
  );
  assert.equal(
    (await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { now: 'yesterday' }) })).reason.code,
    'INVALID_ARGUMENTS',
  );
  assert.equal(
    (await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { limits: { perPage: 200 } }) })).reason.code,
    'INVALID_ARGUMENTS',
  );
  assert.equal(
    (await collectGitLabEvidence({ ...reviewInputs(scenario) })).reason.code,
    'INVALID_ARGUMENTS',
  );
});

test('only read requests are issued to the trusted origin', async () => {
  const scenario = loadScenario('review-valid.json');
  const client = mockClient(scenario.responses);
  await collectGitLabEvidence({ client, ...reviewInputs(scenario) });
  const paths = client.calls.map(({ path }) => path);
  assert.ok(paths.length >= 5, JSON.stringify(paths));
  for (const path of paths) {
    assert.match(path, /^\/projects\/880001\/(merge_requests\/4|approvals)/);
  }
  // No mutation verbs: every request went through `get` and only the
  // documented read endpoints were touched.
  const allowed = [
    '/projects/880001/approvals',
    '/projects/880001/merge_requests/4',
    '/projects/880001/merge_requests/4/approvals',
    '/projects/880001/merge_requests/4/notes',
    '/projects/880001/merge_requests/4/discussions',
  ];
  for (const path of paths) assert.ok(allowed.includes(path), path);
});

test('malformed prior history cannot be sanitized into trusted history', async () => {
  const scenario = loadScenario('review-valid.json');
  for (const priorObserved of [{ complete: true, approvals: [{}], revocations: [] }, { ...EMPTY_HISTORY(), extra: true }]) {
    const result = await collectGitLabEvidence({ client: mockClient(scenario.responses), ...reviewInputs(scenario, { priorObserved }) });
    assert.equal(result.accepted, false);
    assert.equal(result.observationUpdate, null);
  }
});

test('full page without pagination proof denies rather than claiming completeness', async () => {
  const scenario = loadScenario('review-valid.json');
  const responses = clone(scenario.responses);
  responses.notesPages = [{ body: [responses.notesPages[0].body[0]], headers: {} }];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...reviewInputs(scenario, { limits: { perPage: 1 } }) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'PAGINATION_INCOMPLETE');
  assert.equal(result.observationUpdate, null);
});

test('head changes during native approval reads deny and preserve observed history', async () => {
  const scenario = loadScenario('review-valid.json');
  const result = await collectGitLabEvidence({ client: mockClient(scenario.responses, {
    mrSequence: [scenario.responses.mrBefore, scenario.responses.mrAfter, { ...scenario.responses.mrAfter, sha: OTHER_SHA }],
  }), ...reviewInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.reason.code, 'HEAD_CHANGED');
  assert.equal(result.observationUpdate.complete, true);
});

test('release revocations in discussion replies block release agreement', async () => {
  const scenario = loadScenario('release-valid.json');
  const responses = clone(scenario.responses);
  responses.discussionsPages = [{ body: [{ id: 'release-thread', notes: [rawNote(99999, 201, `release-revoke ${SEALED_DIGEST}`, { iid: scenario.inputs.mrIid })] }], headers: { 'x-next-page': '' } }];
  const result = await collectGitLabEvidence({ client: mockClient(responses), ...releaseInputs(scenario) });
  assert.equal(result.accepted, false);
  assert.equal(result.observationUpdate.revocations.some(e => e.noteId === 99999), true);
});


test('pagination cannot skip an intermediate page even without a total header', async () => {
  const scenario = loadScenario('review-valid.json');
  scenario.responses.notesPages[0].headers = { 'x-page': '1', 'x-next-page': '3' };
  const result = await collectGitLabEvidence({ ...reviewInputs(scenario), client: mockClient(scenario.responses) });
  assert.equal(result.accepted, false);
  assert.equal(result.observationUpdate, null);
});
