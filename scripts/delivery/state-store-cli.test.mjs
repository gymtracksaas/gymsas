// Focused CLI tests for scripts/delivery/state-store-cli.mjs (MR06, issue #6).
//
// Covers the CLI-only contract: first-use history initialization, bootstrap
// authorization flags, reconciliation verification-receipt input, and the
// preserved read/resolve-uncertain behavior. All remotes are disposable local
// bare repositories; no live credentials, no external mutation.

import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { makeReceipt } from './state-store.mjs';

const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));
const CLI = join(here, 'state-store-cli.mjs');

// Synthetic fixture identities only.
const COMMITTER = { name: 'Fixture Owner', email: 'fixture@example.invalid' };
const OWNER = 101;
let sequence = 0;
const sha = (c) => c.repeat(40);

function fixtureReceipt(serviceId, attemptId, event) {
  return makeReceipt({
    serviceId: `${serviceId}-${++sequence}`,
    attemptId,
    event,
    payload: { fixture: 'synthetic' },
  });
}

async function makeDisposableRemote(t) {
  const root = await mkdtemp(join(tmpdir(), 'gymsas-state-cli-'));
  t.after(async () => execFileAsync('rm', ['-rf', root]).catch(() => {}));
  const bare = join(root, 'remote.git');
  const work = join(root, 'work');
  await execFileAsync('git', ['init', '--bare', bare]);
  await execFileAsync('git', ['init', work]);
  await execFileAsync('git', ['config', 'user.name', COMMITTER.name], { cwd: work });
  await execFileAsync('git', ['config', 'user.email', COMMITTER.email], { cwd: work });
  await execFileAsync('git', ['remote', 'add', 'origin', bare], { cwd: work });
  return { root, work };
}

async function runCli(args) {
  try {
    const { stdout } = await execFileAsync('node', [CLI, ...args]);
    return { code: 0, stdout };
  } catch (error) {
    return { code: error.code, stdout: error.stdout ?? '' };
  }
}

async function writeJson(root, name, value) {
  const path = join(root, name);
  await writeFile(path, JSON.stringify(value));
  return path;
}

function committerArgs() {
  return ['--committer-name', COMMITTER.name, '--committer-email', COMMITTER.email];
}

async function bootstrap(work, root, flag = ['--writers-disabled']) {
  const receiptFile = await writeJson(root, 'bootstrap-receipt.json', fixtureReceipt('cli-bootstrap', 'bootstrap', 'bootstrap'));
  const result = await runCli([
    'bootstrap', '--repo', work, '--owner-id', String(OWNER),
    '--receipt-file', receiptFile, ...flag, ...committerArgs(),
  ]);
  assert.equal(result.code, 0, result.stdout);
  return JSON.parse(result.stdout);
}

test('CLI bootstrap accepts bare and explicit writers-disabled flag forms', async (t) => {
  for (const flag of [['--writers-disabled'], ['--writers-disabled', 'true'], ['--writers-disabled=true']]) {
    const { root, work } = await makeDisposableRemote(t);
    const claim = await bootstrap(work, root, flag);
    assert.equal(claim.authority, 'state-only');
    assert.equal(claim.parentSha, null);
  }
});

test('CLI bootstrap with explicit writers-disabled false is denied', async (t) => {
  const { root, work } = await makeDisposableRemote(t);
  const receiptFile = await writeJson(root, 'bootstrap-receipt.json', fixtureReceipt('cli-bootstrap-denied', 'bootstrap', 'bootstrap'));
  const result = await runCli([
    'bootstrap', '--repo', work, '--owner-id', String(OWNER),
    '--receipt-file', receiptFile, '--writers-disabled', 'false', ...committerArgs(),
  ]);
  assert.equal(result.code, 1);
  assert.equal(JSON.parse(result.stdout).code, 'STATE_DENIED');
  assert.match(JSON.parse(result.stdout).message, /writersDisabled/);
});

test('CLI first-use history accepts bare and explicit initialize flag forms', async (t) => {
  for (const flag of [['--initialize'], ['--initialize', 'true'], ['--initialize=true']]) {
    const { root, work } = await makeDisposableRemote(t);
    await bootstrap(work, root);
    const subject = sha('a');
    const update = {
      complete: true,
      approvals: [{ noteId: 6001, authorId: 201, subject, mrId: 12, contentHash: 'e'.repeat(64) }],
      revocations: [],
    };
    const updateFile = await writeJson(root, 'update.json', update);
    const initFile = await writeJson(root, 'init.json', fixtureReceipt('cli-history-init', 'history-init', 'history-init'));
    const result = await runCli([
      'apply-history', '--repo', work, ...flag, '--owner-id', String(OWNER),
      '--receipt-file', initFile, '--reason', 'audited first use',
      '--service', 'gitlab', '--project-id', '1', '--mr-id', '12',
      '--kind', 'review', '--subject', subject, '--update-file', updateFile,
      ...committerArgs(),
    ]);
    assert.equal(result.code, 0, result.stdout);
    const claim = JSON.parse(result.stdout);
    assert.equal(claim.historyRevision, 1);
    assert.equal(claim.historyKey, `gitlab:1:12:review:${subject}`);
  }
});

test('CLI first-use history without audited initialization is denied', async (t) => {
  const { root, work } = await makeDisposableRemote(t);
  await bootstrap(work, root);
  const subject = sha('b');
  const update = {
    complete: true,
    approvals: [{ noteId: 6002, authorId: 201, subject, mrId: 13, contentHash: 'f'.repeat(64) }],
    revocations: [],
  };
  const updateFile = await writeJson(root, 'update.json', update);
  const initFile = await writeJson(root, 'init.json', fixtureReceipt('cli-history-init-denied', 'history-init', 'history-init'));
  const baseArgs = [
    '--repo', work, '--owner-id', String(OWNER), '--receipt-file', initFile,
    '--reason', 'audited first use', '--service', 'gitlab', '--project-id', '1',
    '--mr-id', '13', '--kind', 'review', '--subject', subject,
    '--update-file', updateFile, ...committerArgs(),
  ];
  for (const flag of [[], ['--initialize', 'false']]) {
    const result = await runCli(['apply-history', ...flag, ...baseArgs]);
    assert.equal(result.code, 1);
    const denial = JSON.parse(result.stdout);
    assert.equal(denial.code, 'STATE_DENIED');
    assert.match(denial.message, /first-use initialization is required/);
  }
});

test('CLI reconciliation requires --verification-file and persists the receipts', async (t) => {
  const { root, work } = await makeDisposableRemote(t);
  await bootstrap(work, root);

  const attempt = {
    id: 'attempt-recon',
    target: 'prod',
    kind: 'prod-release',
    ownerId: OWNER,
    runId: 'run-recon',
    expectedPreviousTuple: null,
    payloadDigest: 'd'.repeat(64),
    phase: 'reserved',
    intendedOperations: [],
    observedResults: [],
    nomination: null,
  };
  const reserveReceipt = fixtureReceipt('cli-reserve', attempt.id, 'reserve');
  const reserveEvent = {
    type: 'reserve', actorId: OWNER, attempt,
    receipt: { digest: reserveReceipt.digest, serviceId: reserveReceipt.serviceId },
  };
  let result = await runCli([
    'apply-transition', '--repo', work,
    '--event-file', await writeJson(root, 'reserve-event.json', reserveEvent),
    '--receipt-file', await writeJson(root, 'reserve-receipt.json', reserveReceipt),
    ...committerArgs(),
  ]);
  assert.equal(result.code, 0, result.stdout);

  const unknownReceipt = fixtureReceipt('cli-advance-unknown', attempt.id, 'advance');
  const unknownEvent = {
    type: 'advance', actorId: OWNER, attemptId: attempt.id, phase: 'unknown',
    proofs: [], publishedTuple: null,
    receipt: { digest: unknownReceipt.digest, serviceId: unknownReceipt.serviceId },
  };
  result = await runCli([
    'apply-transition', '--repo', work,
    '--event-file', await writeJson(root, 'unknown-event.json', unknownEvent),
    '--receipt-file', await writeJson(root, 'unknown-receipt.json', unknownReceipt),
    ...committerArgs(),
  ]);
  assert.equal(result.code, 0, result.stdout);
  const unknownClaim = JSON.parse(result.stdout);
  assert.equal(unknownClaim.phase, 'unknown');
  assert.ok(unknownClaim.hold, 'failed/unknown attempt retains its hold');

  const observedTuple = {
    target: 'prod',
    appSha: sha('a'),
    configSha: sha('b'),
    schemaPrefix: 'P',
    catalogDigest: 'c'.repeat(64),
    deploymentId: 'fixture-prod',
  };
  const reconcileReceipt = fixtureReceipt('cli-reconcile', attempt.id, 'reconcile');
  const reconcileEvent = {
    type: 'reconcile', actorId: OWNER, attemptId: attempt.id,
    workersStopped: true, observedTuple,
    receipt: { digest: reconcileReceipt.digest, serviceId: reconcileReceipt.serviceId },
  };
  const eventFile = await writeJson(root, 'reconcile-event.json', reconcileEvent);
  const receiptFile = await writeJson(root, 'reconcile-receipt.json', reconcileReceipt);

  const denied = await runCli([
    'apply-transition', '--repo', work, '--event-file', eventFile,
    '--receipt-file', receiptFile, ...committerArgs(),
  ]);
  assert.equal(denied.code, 1);
  const denial = JSON.parse(denied.stdout);
  assert.equal(denial.code, 'STATE_DENIED');
  assert.match(denial.message, /--verification-file/);

  const readAfterDenial = await runCli(['read', '--repo', work]);
  assert.equal(JSON.parse(readAfterDenial.stdout).stateCommit, unknownClaim.stateCommit);

  const verificationFile = await writeJson(root, 'verification.json', {
    workersStoppedEvidence: fixtureReceipt('cli-workers-stopped', attempt.id, 'workers-stopped'),
    providerInspection: fixtureReceipt('cli-provider-inspected', attempt.id, 'provider-inspected'),
  });
  result = await runCli([
    'apply-transition', '--repo', work, '--event-file', eventFile,
    '--receipt-file', receiptFile, '--verification-file', verificationFile,
    ...committerArgs(),
  ]);
  assert.equal(result.code, 0, result.stdout);
  const claim = JSON.parse(result.stdout);
  assert.equal(claim.phase, 'reconciled');
  assert.equal(claim.hold, null);
  assert.notEqual(claim.stateCommit, unknownClaim.stateCommit);

  const read = await runCli(['read', '--repo', work]);
  assert.equal(read.code, 0, read.stdout);
  const summary = JSON.parse(read.stdout);
  assert.deepEqual(summary.publishedTuples, [observedTuple]);
  // bootstrap, reserve, advance, reconcile, workers-stopped, provider-inspected
  assert.equal(summary.receipts, 6);
});

test('CLI preserves read and resolve-uncertain with --name=value flags', async (t) => {
  const { root, work } = await makeDisposableRemote(t);
  const claim = await bootstrap(work, root);
  const read = await runCli(['read', `--repo=${work}`]);
  assert.equal(read.code, 0, read.stdout);
  assert.equal(JSON.parse(read.stdout).stateCommit, claim.stateCommit);
  const resolved = await runCli(['resolve-uncertain', `--repo=${work}`, '--proposed-commit', claim.stateCommit]);
  assert.equal(resolved.code, 0, resolved.stdout);
  assert.equal(JSON.parse(resolved.stdout).confirmed, true);
  const missing = await runCli(['resolve-uncertain', `--repo=${work}`, '--proposed-commit', '0'.repeat(40)]);
  assert.equal(missing.code, 1);
  assert.equal(JSON.parse(missing.stdout).confirmed, false);
});
