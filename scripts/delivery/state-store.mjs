// Atomic durable state store for MR06 (final delivery plan MR06, section 6).
//
// This module is DISABLED outside explicitly authorized rehearsals. It is a
// library plus CLI only: it is not wired to CI, merging, migration,
// publishing, or any live service, and it holds no credentials. Importing
// it performs no network or git operation.
//
// What it does:
// - Persists the merged MR03 lifecycle v1 object EXACTLY (via
//   transitionLifecycle / validateLifecycleState / createLifecycleState from
//   lifecycle-contract.mjs) to `state/v1/lifecycle.json` on the protected
//   state branch (default `ops/delivery-state`).
// - Persists GitLab evidence history (`state/v1/evidence-history.json`) and
//   full immutable receipts (`state/v1/receipts.json`) in separately
//   validated files, committed ATOMICALLY (one commit) with the lifecycle
//   state. One commit = one exact-parent ordinary fast-forward push.
// - A claim is confirmed ONLY after the push is read back from the remote
//   and the observed tip equals the proposed commit. An in-memory
//   transition is never a reservation.
//
// What it does NOT do (explicit integration gaps, see docs/delivery-state.md):
// - No live GitLab push authentication and no MR05 integration yet: the
//   transport takes no token and cannot push to a credentialed remote by
//   itself. MR05 as merged provides no `state` capability or credentialed
//   state-push adapter, and this transport is not MR05-isolated (it inherits
//   PATH/HOME and ambient git configuration, and it is absent from the
//   policy-installation closure). The isolated, owner-authorized execution
//   environment and the policy-closure inclusion remain unintegrated; the git
//   CLI transport here only works against remotes reachable without
//   candidate-supplied credentials (e.g. disposable local remotes in tests).
//   Remote, branch and binary arguments are restricted so they cannot be
//   parsed as git options, refspec globs, or the git ext:: transport helper.
// - No worker-termination or provider-outstanding-request authentication.
//   `workersStopped: true` in a lifecycle event is an assertion by the
//   caller; before reconcile/transfer-hotfix this store additionally
//   requires caller-supplied worker-verification and provider-inspection
//   receipt records, binds each to the reconciled attempt, and persists
//   them, but it cannot prove their truth.
// - No external mutation (merge, SQL, deploy, config) is performed or
//   authorized by a confirmed claim. Handoff objects carry
//   `authority: 'state-only'`; #7/#9 must re-fetch and re-verify.
// - No timeout, TTL, or clock releases a hold. State outage, missing or
//   corrupt state, and unknown versions are blockers, never defaults.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  createLifecycleState,
  transitionLifecycle,
  validateLifecycleState,
} from './lifecycle-contract.mjs';

export const STATE_SCHEMA_VERSION = 1;
export const STATE_BRANCH = 'ops/delivery-state';
export const STATE_FILES = Object.freeze({
  lifecycle: 'state/v1/lifecycle.json',
  history: 'state/v1/evidence-history.json',
  receipts: 'state/v1/receipts.json',
});
export const HISTORY_SERVICES = Object.freeze(['gitlab']);
export const HISTORY_KINDS = Object.freeze(['review', 'release']);

const HEX_40 = /^[0-9a-f]{40}$/;
const HEX_64 = /^[0-9a-f]{64}$/;
const SECRET_KEY = /(token|secret|password|passwd|api[_-]?key|private[_-]?key|credential|authorization|bearer|session[_-]?key)/i;

function deny(code, message) {
  const error = new Error(message);
  error.code = code;
  throw error;
}
const denied = (message) => deny('STATE_DENIED', message);
const outage = (message) => deny('STATE_OUTAGE', message);
const corrupt = (message) => deny('STATE_CORRUPT', message);

function isPlainObject(value) {
  return (
    value !== null &&
    typeof value === 'object' &&
    !Array.isArray(value) &&
    (Object.getPrototypeOf(value) === Object.prototype ||
      Object.getPrototypeOf(value) === null)
  );
}

function assertPlainObject(value, label) {
  if (!isPlainObject(value)) denied(`${label} must be a plain object.`);
}

function assertExactKeys(value, keys, label) {
  const actual = Object.keys(value);
  const unknown = actual.filter((k) => !keys.includes(k));
  const missing = keys.filter((k) => !Object.hasOwn(value, k));
  if (unknown.length) denied(`${label} contains unknown field(s): ${unknown.join(', ')}.`);
  if (missing.length) denied(`${label} is missing field(s): ${missing.join(', ')}.`);
}

function assertPositiveInt(value, label) {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 1) {
    denied(`${label} must be a positive safe integer.`);
  }
  return value;
}

function assertNonEmptyString(value, label) {
  if (typeof value !== 'string' || value.length === 0) {
    denied(`${label} must be a non-empty string.`);
  }
  return value;
}

function assertHex(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) {
    denied(`${label} must be a lowercase hex string matching ${pattern}.`);
  }
  return value;
}

// Git transport argument/ref safeguards. The transport spawns git directly
// (no shell), but a caller-supplied remote, branch or binary must still never
// be parsed as a git option, refspec glob, or the git ext:: transport helper.
// These are defense-in-depth restrictions for a trusted checkout; they do not
// provide MR05 isolation (see module header).
function assertSafeRemote(remote) {
  assertNonEmptyString(remote, 'Transport remote');
  if (remote.startsWith('-')) denied('Transport remote must not start with "-".');
  if (/^ext::/i.test(remote)) denied('Transport remote must not use the git ext:: helper.');
  if (/[\s\0]/.test(remote)) denied('Transport remote must not contain whitespace or control characters.');
  return remote;
}

function assertSafeRefName(ref, label) {
  assertNonEmptyString(ref, label);
  if (ref.startsWith('-') || ref.startsWith('.') || ref.startsWith('/')) {
    denied(`${label} must be a simple branch name, not an option, absolute path or dot-ref.`);
  }
  if (ref.endsWith('/') || ref.endsWith('.') || ref.endsWith('.lock')) {
    denied(`${label} has a malformed trailing separator or suffix.`);
  }
  if (ref.includes('..') || ref.includes('@{') || ref.includes('//') || ref.includes('\\')) {
    denied(`${label} must not contain ref-ambiguous sequences.`);
  }
  if (ref.startsWith('refs/')) denied(`${label} must be a short branch name; the transport adds refs/heads/.`);
  if (!/^[A-Za-z0-9._/-]+$/.test(ref)) {
    denied(`${label} contains characters that are not allowed in a branch name.`);
  }
  return ref;
}

function assertSafeGitBinary(gitBinary) {
  assertNonEmptyString(gitBinary, 'Transport gitBinary');
  if (gitBinary.startsWith('-')) denied('Transport gitBinary must not start with "-".');
  if (/[\s\0]/.test(gitBinary)) denied('Transport gitBinary must be a plain executable name or path without arguments.');
  return gitBinary;
}

function assertNoSecretKeys(value, label, seen = new Set()) {
  if (value === null || typeof value !== 'object') return;
  if (seen.has(value)) denied(`${label} contains a cyclic value.`);
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) assertNoSecretKeys(item, label, seen);
    return;
  }
  for (const [key, child] of Object.entries(value)) {
    if (SECRET_KEY.test(key)) denied(`${label} contains a secret-like key "${key}"; secrets are never stored in state.`);
    assertNoSecretKeys(child, label, seen);
  }
}

// Canonical JSON: sorted keys recursively, arrays in order, no whitespace.
// Only JSON-representable values are accepted.
export function canonicalJson(value) {
  if (value === null) return 'null';
  if (typeof value === 'string') return JSON.stringify(value);
  if (typeof value === 'boolean') return value ? 'true' : 'false';
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value)) denied('Canonical JSON requires finite safe integers only.');
    return String(value);
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  if (isPlainObject(value)) {
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
  }
  denied('Canonical JSON requires plain JSON values only.');
}

export function sha256Canonical(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

// ---- Full immutable receipts ---------------------------------------------
// A full receipt record binds the {digest, serviceId} reference used by the
// lifecycle state to the immutable payload it digests:
//   digest = SHA-256(canonical({serviceId, attemptId, event, payload}))
// Lifecycle receipt refs without a matching full record are never accepted.

export function receiptDigest({ serviceId, attemptId, event, payload }) {
  return sha256Canonical({ serviceId, attemptId, event, payload });
}

export function makeReceipt({ serviceId, attemptId, event, payload }) {
  assertNonEmptyString(serviceId, 'Receipt serviceId');
  assertNonEmptyString(attemptId, 'Receipt attemptId');
  assertNonEmptyString(event, 'Receipt event');
  assertPlainObject(payload, 'Receipt payload');
  assertNoSecretKeys(payload, 'Receipt payload');
  const digest = receiptDigest({ serviceId, attemptId, event, payload });
  return { serviceId, attemptId, event, payload: structuredClone(payload), digest };
}

export function validateReceiptRecord(record, label = 'Receipt record') {
  assertPlainObject(record, label);
  assertExactKeys(record, ['serviceId', 'attemptId', 'event', 'payload', 'digest'], label);
  assertNonEmptyString(record.serviceId, `${label}.serviceId`);
  assertNonEmptyString(record.attemptId, `${label}.attemptId`);
  assertNonEmptyString(record.event, `${label}.event`);
  assertPlainObject(record.payload, `${label}.payload`);
  assertNoSecretKeys(record.payload, `${label}.payload`);
  assertHex(record.digest, HEX_64, `${label}.digest`);
  if (receiptDigest(record) !== record.digest) {
    denied(`${label} digest does not match its canonical payload.`);
  }
  return record;
}

export function emptyReceiptsFile() {
  return { schemaVersion: STATE_SCHEMA_VERSION, records: [] };
}

export function validateReceiptsFile(file) {
  assertPlainObject(file, 'Receipts file');
  assertExactKeys(file, ['schemaVersion', 'records'], 'Receipts file');
  if (file.schemaVersion !== STATE_SCHEMA_VERSION) {
    denied(`Receipts file has unsupported schemaVersion ${JSON.stringify(file.schemaVersion)}.`);
  }
  if (!Array.isArray(file.records)) denied('Receipts file records must be an array.');
  const seen = new Set();
  for (const record of file.records) {
    validateReceiptRecord(record);
    const key = `${record.serviceId}:${record.digest}`;
    if (seen.has(key)) denied(`Receipts file repeats receipt ${key}.`);
    seen.add(key);
  }
  return file;
}

// ---- Evidence history ------------------------------------------------------
// Records are keyed by service/project/MR/kind/subject. A subject change
// creates a NEW record; prior subjects' records are preserved, never
// rewritten or dropped. `complete` must be true for any stored record: an
// incomplete or unreadable update is denied, never turned into first use.
// First use requires an audited initialization (owner + full receipt).

export function historyKey({ service, projectId, mrId, kind, subject }) {
  assertNonEmptyString(service, 'History service');
  assertPositiveInt(projectId, 'History projectId');
  assertPositiveInt(mrId, 'History mrId');
  assertNonEmptyString(kind, 'History kind');
  assertNonEmptyString(subject, 'History subject');
  return `${service}:${projectId}:${mrId}:${kind}:${subject}`;
}

export function emptyHistoryFile() {
  return { schemaVersion: STATE_SCHEMA_VERSION, records: [] };
}

function validateHistoryEntry(entry, label, { subject, mrId }) {
  assertPlainObject(entry, label);
  assertExactKeys(entry, ['noteId', 'authorId', 'subject', 'mrId', 'contentHash'], label);
  assertPositiveInt(entry.noteId, `${label}.noteId`);
  assertPositiveInt(entry.authorId, `${label}.authorId`);
  assertPositiveInt(entry.mrId, `${label}.mrId`);
  assertNonEmptyString(entry.subject, `${label}.subject`);
  assertHex(entry.contentHash, HEX_64, `${label}.contentHash`);
  if (entry.subject !== subject) denied(`${label} subject does not match its history record subject.`);
  if (entry.mrId !== mrId) denied(`${label} mrId does not match its history record MR.`);
  return {
    noteId: entry.noteId,
    authorId: entry.authorId,
    subject: entry.subject,
    mrId: entry.mrId,
    contentHash: entry.contentHash,
  };
}

export function validatePriorObserved(priorObserved, { subject, mrId } = {}) {
  assertPlainObject(priorObserved, 'History priorObserved');
  assertExactKeys(priorObserved, ['complete', 'approvals', 'revocations'], 'History priorObserved');
  if (priorObserved.complete !== true) {
    denied('History priorObserved.complete must be true; incomplete history is never stored as complete.');
  }
  const approvals = priorObserved.approvals;
  const revocations = priorObserved.revocations;
  if (!Array.isArray(approvals) || !Array.isArray(revocations)) {
    denied('History priorObserved approvals/revocations must be arrays.');
  }
  const seen = new Set();
  const clean = (entries, label) =>
    entries.map((entry) => {
      const normalized = validateHistoryEntry(entry, label, { subject, mrId });
      if (seen.has(normalized.noteId)) denied(`History repeats note ID ${normalized.noteId}.`);
      seen.add(normalized.noteId);
      return normalized;
    });
  return {
    complete: true,
    approvals: clean(approvals, 'History approval entry'),
    revocations: clean(revocations, 'History revocation entry'),
  };
}

function validateHistoryRecord(record) {
  assertPlainObject(record, 'History record');
  assertExactKeys(
    record,
    ['key', 'service', 'projectId', 'mrId', 'kind', 'subject', 'priorObserved', 'revision', 'initialization'],
    'History record',
  );
  if (!HISTORY_SERVICES.includes(record.service)) denied(`History record has unknown service ${JSON.stringify(record.service)}.`);
  if (!HISTORY_KINDS.includes(record.kind)) denied(`History record has unknown kind ${JSON.stringify(record.kind)}.`);
  assertPositiveInt(record.projectId, 'History record.projectId');
  assertPositiveInt(record.mrId, 'History record.mrId');
  assertNonEmptyString(record.subject, 'History record.subject');
  if (record.key !== historyKey(record)) denied('History record key does not bind its service/project/MR/kind/subject.');
  assertPositiveInt(record.revision, 'History record.revision');
  validatePriorObserved(record.priorObserved, { subject: record.subject, mrId: record.mrId });
  assertPlainObject(record.initialization, 'History record.initialization');
  assertExactKeys(record.initialization, ['ownerId', 'receipt', 'reason'], 'History record.initialization');
  assertPositiveInt(record.initialization.ownerId, 'History initialization.ownerId');
  assertNonEmptyString(record.initialization.reason, 'History initialization.reason');
  validateReceiptRecord(record.initialization.receipt, 'History initialization receipt');
  return record;
}

export function validateHistoryFile(file) {
  assertPlainObject(file, 'History file');
  assertExactKeys(file, ['schemaVersion', 'records'], 'History file');
  if (file.schemaVersion !== STATE_SCHEMA_VERSION) {
    denied(`History file has unsupported schemaVersion ${JSON.stringify(file.schemaVersion)}.`);
  }
  if (!Array.isArray(file.records)) denied('History file records must be an array.');
  const seen = new Set();
  for (const record of file.records) {
    validateHistoryRecord(record);
    if (seen.has(record.key)) denied(`History file repeats record "${record.key}".`);
    seen.add(record.key);
  }
  return file;
}

// ---- Bundle validation -----------------------------------------------------

export function validateStateBundle({ lifecycle, history, receipts }) {
  try {
    validateLifecycleState(lifecycle);
  } catch (error) {
    denied(`Lifecycle state is invalid: ${error.message}`);
  }
  validateHistoryFile(history);
  validateReceiptsFile(receipts);
  const full = new Map(receipts.records.map((r) => [`${r.serviceId}:${r.digest}`, r]));
  for (const receipt of lifecycle.receipts) {
    const key = `${receipt.ref.serviceId}:${receipt.ref.digest}`;
    const fullReceipt = full.get(key);
    if (!fullReceipt) {
      denied(`Lifecycle receipt ${key} has no stored full receipt.`);
    }
    // The lifecycle receipt binds an attempt and event. The full receipt that
    // backs it must agree, or the durable record would be auditable only by
    // re-deriving which attempt/event the reference was supposed to cover.
    if (fullReceipt.attemptId !== receipt.attemptId) {
      denied(`Lifecycle receipt ${key} is backed by a full receipt for attempt ${fullReceipt.attemptId}, not ${receipt.attemptId}.`);
    }
    if (fullReceipt.event !== receipt.event) {
      denied(`Lifecycle receipt ${key} is backed by a full receipt for event ${fullReceipt.event}, not ${receipt.event}.`);
    }
  }
  for (const record of history.records) {
    const init = record.initialization.receipt;
    if (!full.has(`${init.serviceId}:${init.digest}`)) {
      denied(`History initialization receipt for "${record.key}" has no stored full receipt.`);
    }
  }
  return { lifecycle, history, receipts };
}

function serializeBundle(bundle) {
  return {
    [STATE_FILES.lifecycle]: `${canonicalJson(bundle.lifecycle)}\n`,
    [STATE_FILES.history]: `${canonicalJson(bundle.history)}\n`,
    [STATE_FILES.receipts]: `${canonicalJson(bundle.receipts)}\n`,
  };
}

function parseBundle(files) {
  const read = (path, label) => {
    if (typeof files?.[path] !== 'string') corrupt(`${label} file "${path}" is missing from the state commit.`);
    try {
      return JSON.parse(files[path]);
    } catch {
      corrupt(`${label} file "${path}" is not valid JSON.`);
    }
  };
  const bundle = {
    lifecycle: read(STATE_FILES.lifecycle, 'Lifecycle'),
    history: read(STATE_FILES.history, 'History'),
    receipts: read(STATE_FILES.receipts, 'Receipts'),
  };
  try {
    return validateStateBundle(bundle);
  } catch (error) {
    if (error.code === 'STATE_DENIED') corrupt(error.message);
    throw error;
  }
}

function validateCommitter(committer) {
  assertPlainObject(committer, 'Commit committer');
  assertExactKeys(committer, ['name', 'email'], 'Commit committer');
  assertNonEmptyString(committer.name, 'Commit committer.name');
  assertNonEmptyString(committer.email, 'Commit committer.email');
  if (/[\r\n<>]/.test(committer.name) || /[\r\n<>]/.test(committer.email)) {
    denied('Commit committer identity is malformed.');
  }
  return committer;
}

// ---- Git CLI transport -------------------------------------------------------
// Narrow transport interface (the seam #5 may replace with an isolated
// credentialed implementation). No tokens are accepted here.

export function createGitCliTransport({ repoDir, remote = 'origin', branch = STATE_BRANCH, gitBinary = 'git' } = {}) {
  assertNonEmptyString(repoDir, 'Transport repoDir');
  assertSafeRemote(remote);
  assertSafeRefName(branch, 'Transport branch');
  assertSafeGitBinary(gitBinary);

  const baseEnv = () => ({
    PATH: process.env.PATH ?? '',
    HOME: process.env.HOME ?? '',
    GIT_TERMINAL_PROMPT: '0',
  });

  function runGit(args, { input = undefined, extraEnv = {} } = {}) {
    return new Promise((resolve, reject) => {
      const child = spawn(gitBinary, args, {
        cwd: repoDir,
        env: { ...baseEnv(), ...extraEnv },
        stdio: ['pipe', 'pipe', 'pipe'],
      });
      const stdoutChunks = [];
      let stdoutBytes = 0;
      let settled = false;
      const timer = setTimeout(() => {
        child.kill('SIGKILL');
      }, 30_000);
      child.stdout.on('data', (chunk) => {
        stdoutBytes += chunk.length;
        if (stdoutBytes > 16 * 1024 * 1024) {
          child.kill('SIGKILL');
          return;
        }
        stdoutChunks.push(chunk);
      });
      child.stderr.on('data', () => {});
      const fail = () => {
        const error = new Error('Git transport operation failed; state is unavailable.');
        error.code = 'STATE_OUTAGE';
        reject(error);
      };
      child.on('error', () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        fail();
      });
      child.on('close', (code) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        if (code !== 0) {
          fail();
          return;
        }
        resolve(Buffer.concat(stdoutChunks).toString('utf8'));
      });
      child.stdin.on('error', () => {});
      if (typeof input === 'string') child.stdin.write(input);
      child.stdin.end();
    });
  }

  // Local controller journal, shared by worktrees through Git's common refs.
  // The proposed commit pins both the bytes and its sole expected parent.
  const pendingRef = `refs/delivery-pending/${createHash('sha256').update(`${remote}\0${branch}`).digest('hex')}`;

  return {
    async readPending() {
      const sha = (await runGit(['for-each-ref', '--format=%(objectname)', pendingRef])).trim();
      if (!sha) return null;
      if (!HEX_40.test(sha)) outage('Pending state proposal is malformed.');
      const parents = (await runGit(['rev-list', '--parents', '-n', '1', sha])).trim().split(/\s+/);
      if (parents[0] !== sha || parents.length > 2) outage('Pending state proposal has invalid parents.');
      return { proposedCommitSha: sha, expectedParentSha: parents[1] ?? null };
    },
    async recordPending({ proposedCommitSha }) {
      assertHex(proposedCommitSha, HEX_40, 'Proposed commit SHA');
      // Compare-and-swap: two workers sharing this controller cannot overwrite
      // each other's unresolved proposal. The ref also protects it from GC.
      await runGit(['update-ref', pendingRef, proposedCommitSha, '0'.repeat(40)]);
    },
    async clearPending({ proposedCommitSha }) {
      assertHex(proposedCommitSha, HEX_40, 'Proposed commit SHA');
      await runGit(['update-ref', '-d', pendingRef, proposedCommitSha]);
    },
    async fetchTip() {
      // A concurrent exact-parent push can move the branch between the
      // ls-remote listing and the fetch. Retry the read pair so a transient
      // race is not misreported as a state outage; a genuinely unstable tip
      // still fails after the bounded retries.
      let lastError = null;
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const listed = await runGit(['ls-remote', remote, `refs/heads/${branch}`]);
        const [line] = listed.trim().split('\n').filter(Boolean);
        if (!line) return { tipSha: null };
        const tipSha = line.split(/\s+/)[0];
        if (!HEX_40.test(tipSha)) outage('Git transport returned a malformed remote tip.');
        await runGit(['fetch', '--no-tags', '--quiet', remote, branch]);
        const fetched = (await runGit(['rev-parse', '--verify', 'FETCH_HEAD'])).trim();
        if (fetched === tipSha) return { tipSha };
        lastError = new Error('Git transport fetched tip does not match the listed remote tip.');
        lastError.code = 'STATE_OUTAGE';
      }
      throw lastError;
    },
    async readFiles(tipSha) {
      if (!HEX_40.test(tipSha)) outage('Git transport requires a valid tip SHA to read state.');
      const files = {};
      for (const path of Object.values(STATE_FILES)) {
        files[path] = await runGit(['cat-file', '-p', `${tipSha}:${path}`]);
      }
      return files;
    },
    async createCommit({ parentSha, files, message, committer }) {
      validateCommitter(committer);
      assertNonEmptyString(message, 'Commit message');
      if (parentSha !== null && !HEX_40.test(parentSha)) denied('Commit parent SHA is malformed.');
      const indexDir = await mkdtemp(join(tmpdir(), 'gymsas-state-index-'));
      const indexFile = join(indexDir, 'index');
      const env = {
        GIT_INDEX_FILE: indexFile,
        GIT_AUTHOR_NAME: committer.name,
        GIT_AUTHOR_EMAIL: committer.email,
        GIT_COMMITTER_NAME: committer.name,
        GIT_COMMITTER_EMAIL: committer.email,
      };
      try {
        await runGit(['read-tree', '--empty'], { extraEnv: env });
        for (const [path, content] of Object.entries(files)) {
          if (typeof content !== 'string') denied('Commit file content must be a string.');
          const blob = (await runGit(['hash-object', '-w', '--stdin'], { input: content, extraEnv: env })).trim();
          if (!HEX_40.test(blob)) outage('Git transport returned a malformed blob SHA.');
          await runGit(['update-index', '--add', '--cacheinfo', `100644,${blob},${path}`], { extraEnv: env });
        }
        const tree = (await runGit(['write-tree'], { extraEnv: env })).trim();
        if (!HEX_40.test(tree)) outage('Git transport returned a malformed tree SHA.');
        const commitArgs = ['commit-tree', tree, '-m', message];
        if (parentSha !== null) commitArgs.push('-p', parentSha);
        const commitSha = (await runGit(commitArgs, { extraEnv: env })).trim();
        if (!HEX_40.test(commitSha)) outage('Git transport returned a malformed commit SHA.');
        return { commitSha };
      } finally {
        await rm(indexDir, { recursive: true, force: true }).catch(() => {});
      }
    },
    async push({ commitSha, expectedParentSha, branch: pushBranch = branch }) {
      if (!HEX_40.test(commitSha)) denied('Push commit SHA is malformed.');
      if (expectedParentSha !== null && !HEX_40.test(expectedParentSha)) denied('Push expected parent SHA is malformed.');
      assertSafeRefName(pushBranch, 'Push branch');
      // Ordinary fast-forward push only: no --force, no rebase, no merge.
      await runGit(['push', '--no-verify', remote, `${commitSha}:refs/heads/${pushBranch}`]);
      return { pushed: true };
    },
  };
}

// ---- State store -------------------------------------------------------------

function mergeReceipts(current, additions) {
  const records = [...current.records];
  for (const addition of additions) {
    validateReceiptRecord(addition);
    const key = `${addition.serviceId}:${addition.digest}`;
    const existing = records.find((r) => `${r.serviceId}:${r.digest}` === key);
    if (existing) {
      if (canonicalJson(existing) !== canonicalJson(addition)) {
        denied(`Conflicting full receipts for ${key}.`);
      }
      continue;
    }
    records.push(structuredClone(addition));
  }
  return { schemaVersion: STATE_SCHEMA_VERSION, records };
}

function confirmedClaim({ stateCommit, parentSha, bundle }) {
  const { lifecycle, history } = bundle;
  const attempt = lifecycle.hold
    ? lifecycle.activeAttempts.find((a) => a.id === lifecycle.hold.attemptId)
    : null;
  const latest = lifecycle.activeAttempts.at(-1) ?? null;
  return {
    stateCommit,
    parentSha,
    hold: lifecycle.hold ? structuredClone(lifecycle.hold) : null,
    attemptId: attempt?.id ?? latest?.id ?? null,
    payloadDigest: attempt?.payloadDigest ?? latest?.payloadDigest ?? null,
    phase: attempt?.phase ?? latest?.phase ?? null,
    durableIntent: structuredClone(attempt?.intendedOperations ?? latest?.intendedOperations ?? []),
    evidenceHistoryRevision: history.records.reduce((max, r) => Math.max(max, r.revision), 0),
    lifecycle: structuredClone(lifecycle),
    authority: 'state-only',
  };
}

function uncertain({ proposedCommitSha, expectedParentSha }, code = 'STATE_UNCERTAIN') {
  const error = new Error(`State push ${proposedCommitSha} requires reconciliation before another mutation.`);
  error.code = code;
  error.proposedCommitSha = proposedCommitSha;
  error.expectedParentSha = expectedParentSha;
  throw error;
}

export function createStateStore({ transport, branch = STATE_BRANCH } = {}) {
  if (!transport || typeof transport !== 'object') denied('State store requires a transport object.');
  for (const method of ['fetchTip', 'readFiles', 'createCommit', 'push', 'readPending', 'recordPending', 'clearPending']) {
    if (typeof transport[method] !== 'function') denied(`State store transport is missing ${method}().`);
  }
  assertNonEmptyString(branch, 'State store branch');

  async function readState() {
    let tipSha;
    try {
      ({ tipSha } = await transport.fetchTip());
    } catch (error) {
      if (error.code === 'STATE_OUTAGE' || error.code === 'STATE_DENIED') throw error;
      outage('State outage: the state branch could not be read.');
    }
    if (tipSha === null) {
      denied(`State branch "${branch}" is absent; normal operation is blocked until audited bootstrap.`);
    }
    let files;
    try {
      files = await transport.readFiles(tipSha);
    } catch (error) {
      if (error.code === 'STATE_OUTAGE' || error.code === 'STATE_CORRUPT') throw error;
      outage('State outage: committed state files could not be read.');
    }
    const bundle = parseBundle(files);
    return { commitSha: tipSha, bundle };
  }

  // Single exact-parent commit+push, confirmed only by read-back. Never
  // retries a push: an ambiguous failure is reconciled by fetching the
  // exact committed state before any further operation.
  async function commitBundle({ expectedParentSha, bundle, message = 'Delivery state update', committer }) {
    const pending = await transport.readPending();
    if (pending) uncertain(pending);
    validateStateBundle(bundle);
    validateCommitter(committer);
    assertNonEmptyString(message, 'Commit message');
    if (expectedParentSha !== null && !HEX_40.test(expectedParentSha)) denied('Expected parent SHA is malformed.');

    let observed;
    try {
      ({ tipSha: observed } = await transport.fetchTip());
    } catch (error) {
      if (error.code === 'STATE_OUTAGE' || error.code === 'STATE_DENIED') throw error;
      outage('State outage: the state branch could not be read before committing.');
    }
    if (observed !== expectedParentSha) {
      deny('STATE_CONFLICT', `State tip moved: expected parent ${expectedParentSha ?? 'absent'}, observed ${observed ?? 'absent'}. Re-read and re-evaluate; the in-memory transition is not a reservation.`);
    }

    const files = serializeBundle(bundle);
    let commitSha;
    try {
      ({ commitSha } = await transport.createCommit({ parentSha: expectedParentSha, files, message, committer }));
    } catch (error) {
      if (error.code === 'STATE_DENIED') throw error;
      outage('State outage: the state commit could not be created.');
    }

    const proposal = { proposedCommitSha: commitSha, expectedParentSha };
    // Persist BEFORE attempting the remote write. A killed process leaves this
    // record intact, so its replacement cannot issue another mutation.
    await transport.recordPending(proposal);
    let pushFailed = false;
    try {
      await transport.push({ commitSha, expectedParentSha, branch });
    } catch {
      pushFailed = true;
      // A failed response is not proof of rejection. Read back once, never
      // retry, and retain the journal unless the exact proposal is confirmed.
    }
    let readBack;
    try {
      ({ tipSha: readBack } = await transport.fetchTip());
    } catch {
      uncertain(proposal);
    }
    if (readBack !== commitSha) uncertain(proposal, pushFailed && readBack !== expectedParentSha ? 'STATE_CONFLICT' : 'STATE_UNCERTAIN');
    // Validate the bytes at the observed commit before releasing the journal.
    let confirmedBundle;
    try {
      confirmedBundle = parseBundle(await transport.readFiles(commitSha));
      await transport.clearPending(proposal);
    } catch {
      uncertain(proposal);
    }
    return confirmedClaim({ stateCommit: commitSha, parentSha: expectedParentSha, bundle: confirmedBundle });
  }

  async function bootstrap({ ownerId, initializationReceipt, writersDisabled, committer, message = 'Initialize delivery state (audited bootstrap)' } = {}) {
    assertPositiveInt(ownerId, 'Bootstrap ownerId');
    if (writersDisabled !== true) {
      denied('Bootstrap requires explicit writersDisabled: true; writers must be disabled while the state branch is created.');
    }
    validateReceiptRecord(initializationReceipt, 'Bootstrap initialization receipt');
    const { tipSha } = await transport.fetchTip().catch((error) => {
      if (error.code === 'STATE_OUTAGE' || error.code === 'STATE_DENIED') throw error;
      outage('State outage: the state branch could not be read during bootstrap.');
    });
    if (tipSha !== null) denied(`State branch "${branch}" already exists; bootstrap is denied.`);
    const bundle = {
      lifecycle: createLifecycleState(),
      history: emptyHistoryFile(),
      receipts: { schemaVersion: STATE_SCHEMA_VERSION, records: [structuredClone(initializationReceipt)] },
    };
    validateStateBundle(bundle);
    return commitBundle({ expectedParentSha: null, bundle, message, committer });
  }

  async function applyTransition({ event, receipt, extraReceipts = [], reconciliationVerification = null, committer, message } = {}) {
    if (!event || typeof event !== 'object') denied('A lifecycle event is required.');
    validateReceiptRecord(receipt, 'Transition receipt');
    if (receipt.event !== event.type) {
      denied('The full receipt event does not match the lifecycle event type.');
    }
    if (event.receipt?.digest !== receipt.digest || event.receipt?.serviceId !== receipt.serviceId) {
      denied('The full receipt does not match the lifecycle event receipt reference.');
    }
    // The main receipt's attempt/event binding is enforced authoritatively by
    // validateStateBundle against the lifecycle receipt the transition
    // appends (transfer-hotfix and nominate bind it to a different attempt
    // than event.attemptId). Extra receipts have no lifecycle ref, so they are
    // bound to the event attempt here.
    const eventAttemptId = event.attemptId ?? event.attempt?.id ?? null;
    if (eventAttemptId === null && extraReceipts.length > 0) {
      denied('Extra receipts require a lifecycle event attempt context.');
    }
    for (const extra of extraReceipts) {
      validateReceiptRecord(extra, 'Extra receipt');
      if (extra.event !== event.type) {
        denied('An extra receipt event does not match the lifecycle event type.');
      }
      if (eventAttemptId !== null && extra.attemptId !== eventAttemptId) {
        denied('An extra receipt attemptId does not match the lifecycle event attempt.');
      }
    }
    if (reconciliationVerification !== null && !['reconcile', 'transfer-hotfix'].includes(event.type)) {
      denied('reconciliationVerification is only valid for reconcile and transfer-hotfix events.');
    }
    if (['reconcile', 'transfer-hotfix'].includes(event.type)) {
      // The lifecycle boolean alone never releases a hold at this layer:
      // the caller must supply worker/provider verification receipts
      // (whose truth the caller authenticates; see module header). Each
      // verification receipt is bound to the attempt being reconciled so
      // the linkage is auditable and cannot be replayed from another attempt.
      if (!reconciliationVerification || typeof reconciliationVerification !== 'object') {
        denied('Reconciliation requires reconciliationVerification with worker and provider receipt records.');
      }
      for (const key of ['workersStoppedEvidence', 'providerInspection']) {
        validateReceiptRecord(reconciliationVerification[key], `Reconciliation ${key}`);
        if (eventAttemptId === null || reconciliationVerification[key].attemptId !== eventAttemptId) {
          denied(`Reconciliation ${key} must be bound to the lifecycle event attempt.`);
        }
      }
    }

    const current = await readState();
    let next;
    try {
      next = transitionLifecycle(current.bundle.lifecycle, event);
    } catch (error) {
      denied(`Lifecycle transition denied: ${error.message}`);
    }
    const additions = [
      receipt,
      ...extraReceipts,
      ...(reconciliationVerification
        ? [reconciliationVerification.workersStoppedEvidence, reconciliationVerification.providerInspection]
        : []),
    ];
    const bundle = {
      lifecycle: next,
      history: structuredClone(current.bundle.history),
      receipts: mergeReceipts(current.bundle.receipts, additions),
    };
    return commitBundle({
      expectedParentSha: current.commitSha,
      bundle,
      message: message ?? `Delivery state: ${event.type}`,
      committer,
    });
  }

  async function applyHistoryUpdate({
    service = 'gitlab',
    projectId,
    mrId,
    kind,
    subject,
    observationUpdate,
    initialization = null,
    committer,
    message,
  } = {}) {
    if (!HISTORY_SERVICES.includes(service)) denied(`Unknown history service ${JSON.stringify(service)}.`);
    if (!HISTORY_KINDS.includes(kind)) denied(`Unknown history kind ${JSON.stringify(kind)}.`);
    assertPositiveInt(projectId, 'History projectId');
    assertPositiveInt(mrId, 'History mrId');
    assertNonEmptyString(subject, 'History subject');
    // Both accepted and denied collector results hand their update here.
    // An incomplete/unreadable update is denied and never stored.
    const update = validatePriorObserved(observationUpdate, { subject, mrId });

    const current = await readState();
    const key = historyKey({ service, projectId, mrId, kind, subject });
    const existing = current.bundle.history.records.find((r) => r.key === key);
    const additions = [];
    let record;
    if (existing) {
      // Prior observations are barriers, not a set of IDs: each prior entry
      // must survive byte-for-byte in the same bucket (approvals vs
      // revocations). A changed contentHash is an edited note and a moved
      // entry is a changed observation; both deny rather than overwrite the
      // barrier.
      const assertPreserved = (priorEntries, updatedEntries, bucket) => {
        for (const priorEntry of priorEntries) {
          const updated = updatedEntries.find((entry) => entry.noteId === priorEntry.noteId);
          if (!updated) {
            denied(`History update for "${key}" drops prior observation ${priorEntry.noteId} from the ${bucket} bucket; deletion/edit barriers must be preserved.`);
          }
          if (canonicalJson(updated) !== canonicalJson(priorEntry)) {
            denied(`History update for "${key}" changes prior ${bucket} observation ${priorEntry.noteId}; prior bytes must be preserved exactly.`);
          }
        }
      };
      assertPreserved(existing.priorObserved.approvals, update.approvals, 'approval');
      assertPreserved(existing.priorObserved.revocations, update.revocations, 'revocation');
      record = {
        ...structuredClone(existing),
        priorObserved: update,
        revision: existing.revision + 1,
      };
    } else {
      // First use is never silent: an audited trusted initialization
      // record (owner + full receipt + reason) is mandatory.
      if (!initialization || typeof initialization !== 'object') {
        denied(`History record "${key}" has no prior record; audited first-use initialization is required.`);
      }
      assertExactKeys(initialization, ['ownerId', 'receipt', 'reason'], 'History initialization');
      assertPositiveInt(initialization.ownerId, 'History initialization.ownerId');
      assertNonEmptyString(initialization.reason, 'History initialization.reason');
      validateReceiptRecord(initialization.receipt, 'History initialization receipt');
      additions.push(initialization.receipt);
      record = {
        key,
        service,
        projectId,
        mrId,
        kind,
        subject,
        priorObserved: update,
        revision: 1,
        initialization: structuredClone(initialization),
      };
      validateHistoryRecord(record);
    }
    const records = existing
      ? current.bundle.history.records.map((r) => (r.key === key ? record : r))
      : [...current.bundle.history.records, record];
    const bundle = {
      lifecycle: structuredClone(current.bundle.lifecycle),
      history: { schemaVersion: STATE_SCHEMA_VERSION, records },
      receipts: mergeReceipts(current.bundle.receipts, additions),
    };
    const claim = await commitBundle({
      expectedParentSha: current.commitSha,
      bundle,
      message: message ?? `Delivery state: evidence history ${key} rev ${record.revision}`,
      committer,
    });
    return { ...claim, historyKey: key, historyRevision: record.revision };
  }

  // Recovery read-back for an uncertain push. Never pushes, never retries:
  // it only reports whether the exact proposed commit is the remote tip.
  async function resolveUncertain({ proposedCommitSha } = {}) {
    assertHex(proposedCommitSha, HEX_40, 'Proposed commit SHA');
    const pending = await transport.readPending();
    if (pending && pending.proposedCommitSha !== proposedCommitSha) uncertain(pending);
    const { tipSha } = await transport.fetchTip();
    if (tipSha === proposedCommitSha) {
      // Never re-fetch here: a second tip read could return a different commit
      // and incorrectly attach its state to the original confirmation.
      const bundle = parseBundle(await transport.readFiles(tipSha));
      const claim = confirmedClaim({ stateCommit: tipSha, parentSha: pending?.expectedParentSha ?? null, bundle });
      if (pending) await transport.clearPending(pending);
      return { confirmed: true, ...claim };
    }
    return { confirmed: false, proposedCommitSha, expectedParentSha: pending?.expectedParentSha ?? null, observedTipSha: tipSha };
  }

  return { readState, commitBundle, bootstrap, applyTransition, applyHistoryUpdate, resolveUncertain };
}
